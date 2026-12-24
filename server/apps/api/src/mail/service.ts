import type { Redis } from 'ioredis';
import { toMailError, type Mail, type MailError, type MailSender } from './sender.js';

/** 로그에 적는 메일의 쓰임. 가입 메일만 하루 상한의 절반까지 쓴다. */
export type MailPurpose = 'signup' | 'add' | 'device' | 'reset' | 'notice';

export interface MailMeta {
  purpose: MailPurpose;
  flowId?: string;
  userId?: string;
}

export interface MailServiceOptions {
  sender: MailSender;
  redis: Redis;
  dailyCap: number;
  now?: () => number;
  /** 고장일 때 연결을 다시 보는 간격. */
  recheckMs?: number;
  log?: (entry: Record<string, unknown>) => void;
}

// KEYS: 전체, 가입. ARGV: 전체 상한, 가입이면 가입 상한(아니면 빈 값).
const RESERVE = `
if tonumber(redis.call('get', KEYS[1]) or '0') >= tonumber(ARGV[1]) then return 0 end
if ARGV[2] ~= '' then
  if tonumber(redis.call('get', KEYS[2]) or '0') >= tonumber(ARGV[2]) then return 0 end
  redis.call('incr', KEYS[2])
  redis.call('expire', KEYS[2], 172800)
end
redis.call('incr', KEYS[1])
redis.call('expire', KEYS[1], 172800)
return 1
`;

/**
 * 서버 전체의 메일 상태와 하루 상한. 상태는 모든 주소에 같게 드러나므로,
 * 받는 주소 하나의 거절은 상태를 바꾸지 않는다(명세 09 §7).
 *
 * 쓰는 법: 답하기 전에 `reserve`(없는 주소의 요청도), 답을 보낸 뒤에 `deliver`.
 */
export class MailService {
  private broken = false;
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private readonly now: () => number;
  private readonly log: (entry: Record<string, unknown>) => void;

  constructor(private readonly options: MailServiceOptions) {
    this.now = options.now ?? Date.now;
    this.log = options.log ?? ((entry) => console.log(JSON.stringify(entry)));
  }

  get healthy(): boolean {
    return !this.broken;
  }

  /** 시작할 때 연결·인증을 한 번 본다. 실패해도 던지지 않는다. */
  async start(): Promise<void> {
    try {
      await this.options.sender.check();
    } catch (e) {
      this.fail(toMailError(e), {});
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** 오늘 몫에서 한 통을 뗀다. 고장이거나 상한이면 `false`. */
  async reserve(purpose: MailPurpose): Promise<boolean> {
    if (this.broken) return false;
    const day = new Date(this.now()).toISOString().slice(0, 10);
    const cap = this.options.dailyCap;
    const signupCap = purpose === 'signup' || purpose === 'add' ? String(Math.floor(cap / 2)) : '';
    const ok = (await this.options.redis.eval(RESERVE, 2, `mail:day:${day}`, `mail:day:${day}:signup`, cap, signupCap)) === 1;
    if (!ok) this.log({ event: 'mail', purpose, stage: 'daily_cap' });
    return ok;
  }

  /** 던지지 않는다. 다시 보내기는 사용자가 누른다(코드를 대기열에 남기지 않는다). */
  async deliver(mail: Mail, meta: MailMeta): Promise<void> {
    try {
      await this.options.sender.send(mail);
      this.log({ event: 'mail', ...meta, stage: 'accepted' });
    } catch (e) {
      const error = toMailError(e);
      if (error.stage === 'recipient') this.log({ event: 'mail', ...meta, stage: error.stage, code: error.responseCode });
      else this.fail(error, meta);
    }
  }

  private fail(error: MailError, meta: Partial<MailMeta>): void {
    this.log({ event: 'mail', ...meta, stage: error.stage, code: error.responseCode, hint: MAIL_FIX_KEYS[error.stage] });
    this.broken = true;
    this.recheckLater();
  }

  private recheckLater(): void {
    if (this.timer || this.stopped) return;
    this.timer = setTimeout(() => {
      void this.options.sender.check().then(
        () => {
          this.timer = null;
          this.broken = false;
          this.log({ event: 'mail', stage: 'recovered' });
        },
        () => {
          this.timer = null;
          this.recheckLater();
        },
      );
    }, this.options.recheckMs ?? 60_000);
    this.timer.unref();
  }
}

export const MAIL_FIX_KEYS = {
  connect: 'MAIL_HOST·MAIL_PORT',
  tls: 'MAIL_TLS·MAIL_PORT',
  auth: 'MAIL_USER·MAIL_PASSWORD',
  from: 'MAIL_FROM',
  recipient: '받는 주소',
  message: 'MAIL_FROM·계정의 보내기 한도',
} as const;
