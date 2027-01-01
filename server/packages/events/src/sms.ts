// 문자 발송(명세 17 §9). 업체 어댑터는 `SmsSender` 를 구현해 `SMS_SENDERS` 에 더한다.
import { DEFAULT_SMS_COUNTRIES, SMS_PROVIDERS, phoneIdentityOn } from '@pickle/protocol';

export type SmsResult = { ok: true; id: string } | { ok: false; error: 'invalid_number' | 'no_balance' | 'rejected' | 'unavailable'; code?: string };

export interface SmsSender {
  send(to: string, text: string): Promise<SmsResult>;
  balance?(): Promise<number>;
  senderExpiresAt?(): Promise<Date>;
}

export interface SmsConfig {
  provider: (typeof SMS_PROVIDERS)[number];
  /** 서버 전체가 하루(KST)·30일에 보낼 수 있는 건수. */
  dailyCap: number;
  monthlyCap: number;
  /** 문자를 받을 수 있는 국가 번호. 없으면 한국만. */
  countries?: string[];
}

const SMS_TIMEOUT_MS = 10_000;

function cap(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${key} 는 0 이상의 정수여야 한다`);
  return n;
}

function countries(env: NodeJS.ProcessEnv): string[] {
  const named = (env.SMS_COUNTRIES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (named.some((c) => !/^[1-9]\d{0,2}$/.test(c))) throw new Error('SMS_COUNTRIES 는 국가 번호를 쉼표로 적는다');
  return named.length > 0 ? named : DEFAULT_SMS_COUNTRIES;
}

/** 꺼진 서버면 null. */
export function loadSmsConfig(env: NodeJS.ProcessEnv): SmsConfig | null {
  const provider = env.SMS_PROVIDER?.trim();
  if (provider && !(SMS_PROVIDERS as readonly string[]).includes(provider)) console.warn('[api] 번호 인증을 끈다 — SMS_PROVIDER 를 알 수 없다');
  if (!phoneIdentityOn(env)) return null;
  return { provider: provider as SmsConfig['provider'], dailyCap: cap(env, 'SMS_DAILY_CAP', 100), monthlyCap: cap(env, 'SMS_MONTHLY_CAP', 1000), countries: countries(env) };
}

/** 발신번호 만료(`SMS_SENDER_EXPIRES`)까지 남은 날. 켠 서버가 아니거나 날짜가 없으면 null. */
export function smsSenderDaysLeft(env: NodeJS.ProcessEnv, now: number): number | null {
  const at = Date.parse(env.SMS_SENDER_EXPIRES?.trim() ?? '');
  return phoneIdentityOn(env) && !Number.isNaN(at) ? Math.floor((at - now) / 86_400_000) : null;
}

/** 문자를 보내지 않는다. 코드를 로그에 쓰는 곳은 여기뿐이다. */
export const stubSmsSender: SmsSender = {
  send: async (to, text) => {
    console.log(JSON.stringify({ event: 'sms_stub', last4: to.slice(-4), code: /\d{6}/.exec(text)?.[0] ?? '' }));
    return { ok: true, id: 'stub' };
  },
};

export const SMS_SENDERS: Record<SmsConfig['provider'], SmsSender> = { stub: stubSmsSender };

/** 던지거나 10초를 넘으면 업체 장애다. */
export async function sendSms(sender: SmsSender, to: string, text: string, timeoutMs = SMS_TIMEOUT_MS): Promise<SmsResult> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      sender.send(to, text),
      new Promise<SmsResult>((resolve) => (timer = setTimeout(() => resolve({ ok: false, error: 'unavailable' }), timeoutMs))),
    ]);
  } catch {
    return { ok: false, error: 'unavailable' };
  } finally {
    clearTimeout(timer);
  }
}
