import { createTransport, type Transporter } from 'nodemailer';
import type { MailConfig } from './config.js';

export interface Mail {
  to: string;
  subject: string;
  /** 본문은 글만 쓴다. */
  text: string;
}

/** 어디에서 멈췄나. 고칠 설정 키와 「서버 고장인가 받는 주소의 거절인가」가 여기서 갈린다. */
export type MailStage = 'connect' | 'tls' | 'auth' | 'from' | 'recipient' | 'message';

/** 단계와 SMTP 응답 숫자만 담는다. 서버가 돌려준 글에는 주소가 섞여 오므로 원래 오류를 붙이지 않는다. */
export class MailError extends Error {
  constructor(
    readonly stage: MailStage,
    readonly responseCode: number | null = null,
  ) {
    super(`mail ${stage}${responseCode === null ? '' : ` ${responseCode}`}`);
    this.name = 'MailError';
  }
}

export interface MailSender {
  /** 실패는 `MailError`. */
  send(mail: Mail): Promise<void>;
  /** 메일을 보내지 않고 연결·TLS·인증까지 본다. */
  check(): Promise<void>;
}

/** 시험용. 보낸 것을 쌓고, `failure` 를 두면 그 오류를 낸다. */
export class MemoryMailSender implements MailSender {
  readonly sent: Mail[] = [];
  failure: MailError | null = null;

  async send(mail: Mail): Promise<void> {
    if (this.failure) throw this.failure;
    this.sent.push(mail);
  }

  async check(): Promise<void> {
    if (this.failure) throw this.failure;
  }
}

/** 받는·보내는 주소는 ASCII 하나만. 줄바꿈이나 목록 꼴이 헤더·명령에 섞이지 않게 한다. */
export const isMailAddress = (raw: string): boolean => raw.length <= 254 && /^[!#-'*+\-/-9=?A-Z^-~.]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*$/.test(raw);

export interface SmtpTimeouts {
  connectMs: number;
  sendMs: number;
}

export const SMTP_TIMEOUTS: SmtpTimeouts = { connectMs: 10_000, sendMs: 20_000 };

interface SmtpFailure {
  code?: string;
  command?: string;
  responseCode?: number;
  response?: string;
  message?: string;
}

export function toMailError(raw: unknown): MailError {
  if (raw instanceof MailError) return raw;
  const e = (raw ?? {}) as SmtpFailure;
  const code = typeof e.responseCode === 'number' ? e.responseCode : null;
  const command = e.command ?? '';
  const stage = ((): MailStage => {
    if (e.code === 'EAUTH' || e.code === 'ENOAUTH' || command.startsWith('AUTH') || code === 530 || code === 535) return 'auth';
    if (e.code === 'ETLS' || command === 'STARTTLS') return 'tls';
    if (command === 'MAIL FROM') return 'from';
    if (command === 'RCPT TO') return 'recipient';
    // 본문 단계의 거절 가운데 받는 주소·우편함 탓(5.1.x·5.2.x)은 서버 고장이 아니다.
    if (command === 'DATA') return /\b[45]\.[12]\.\d/.test(e.response ?? '') ? 'recipient' : 'message';
    if (/certificate|self.signed|\bssl\b|\btls\b|wrong version number/i.test(e.message ?? '')) return 'tls';
    return 'connect';
  })();
  return new MailError(stage, code);
}

export class SmtpMailSender implements MailSender {
  private readonly transport: Transporter;

  constructor(
    private readonly config: MailConfig,
    private readonly timeouts: SmtpTimeouts = SMTP_TIMEOUTS,
  ) {
    this.transport = createTransport({
      host: config.host,
      port: config.port,
      secure: config.tls === 'tls',
      // `starttls` 는 암호화가 안 되면 끊고, `none` 은 서버가 권해도 올리지 않는다.
      requireTLS: config.tls === 'starttls',
      ignoreTLS: config.tls === 'none',
      ...(config.auth ? { auth: { user: config.auth.user, pass: config.auth.password } } : {}),
      connectionTimeout: timeouts.connectMs,
      greetingTimeout: timeouts.connectMs,
      socketTimeout: timeouts.sendMs,
      dnsTimeout: timeouts.connectMs,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  async send(mail: Mail): Promise<void> {
    if (!isMailAddress(mail.to)) throw new MailError('recipient');
    await this.within(this.transport.sendMail({ from: this.config.from, to: mail.to, subject: mail.subject, text: mail.text }));
  }

  async check(): Promise<void> {
    await this.within(this.transport.verify());
  }

  /** 서버가 조금씩 흘려 보내면 무응답 제한에 안 걸린다. 전체 시간도 끊는다. */
  private async within(work: Promise<unknown>): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new MailError('connect')), this.timeouts.sendMs);
    });
    try {
      await Promise.race([work, late]);
    } catch (e) {
      throw toMailError(e);
    } finally {
      clearTimeout(timer);
    }
  }
}
