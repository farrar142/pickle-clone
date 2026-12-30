import { PLACEHOLDER_BASE_URL } from '../placeholderUrl.js';
import { isMailAddress } from './sender.js';

export type MailTls = 'tls' | 'starttls' | 'none';

export interface MailConfig {
  preset: MailPreset;
  host: string;
  port: number;
  tls: MailTls;
  auth: { user: string; password: string } | null;
  from: string;
  /** 서버 전체가 하루에 보내는 통 수의 상한. */
  dailyCap: number;
}

interface Preset {
  host?: (env: NodeJS.ProcessEnv) => string;
  port?: number;
  tls?: MailTls;
  /** `fixed` 는 아이디가 정해져 있고 비밀번호만 받는다. */
  auth: 'none' | 'account' | 'optional' | { fixed: string };
  /** `MAIL_FROM` 이 비었을 때. 없으면 필수다. */
  from?: (user: string) => string;
}

const naverAddress = (id: string): string => (id.includes('@') ? id : `${id}@naver.com`);

const PRESETS = {
  mailpit: { host: () => 'mailpit', port: 1025, tls: 'none', auth: 'none', from: () => 'pickle@localhost' },
  gmail: { host: () => 'smtp.gmail.com', port: 465, tls: 'tls', auth: 'account', from: (user) => user },
  naver: { host: () => 'smtp.naver.com', port: 465, tls: 'tls', auth: 'account', from: (user) => naverAddress(user) },
  resend: { host: () => 'smtp.resend.com', port: 465, tls: 'tls', auth: { fixed: 'resend' } },
  sendgrid: { host: () => 'smtp.sendgrid.net', port: 587, tls: 'starttls', auth: { fixed: 'apikey' } },
  ses: {
    host: (env) => {
      const region = env.MAIL_REGION ?? '';
      if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) throw new Error('MAIL_PRESET=ses 는 MAIL_REGION 이 필요하다');
      return `email-smtp.${region}.amazonaws.com`;
    },
    port: 587,
    tls: 'starttls',
    auth: 'account',
  },
  custom: { auth: 'optional' },
} satisfies Record<string, Preset>;

export type MailPreset = keyof typeof PRESETS;

function required(env: NodeJS.ProcessEnv, key: string): string {
  const v = env[key];
  if (!v) throw new Error(`환경 변수 ${key} 가 비어 있다 — .env 에 채운다`);
  return v;
}

function positive(raw: string, key: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`환경 변수 ${key} 는 양의 정수여야 한다`);
  return n;
}

/** 오류에는 키 이름만 적는다. 값에는 계정·비밀번호가 있다. */
export function loadMailConfig(env: NodeJS.ProcessEnv = process.env): MailConfig {
  const name = required(env, 'MAIL_PRESET');
  if (!Object.hasOwn(PRESETS, name)) throw new Error(`MAIL_PRESET 은 ${Object.keys(PRESETS).join('·')} 가운데 하나다`);
  const preset = name as MailPreset;
  const p: Preset = PRESETS[preset];

  // 밖에서 들어오는 서버의 확인 코드가 암호화 없이 연습용 메일함에 쌓이지 않게 한다. `MAIL_SANDBOX_ALLOW` 는 start.sh 의 스텁만 넣는다.
  if (preset === 'mailpit' && env.MAIL_SANDBOX_ALLOW !== '1' && env.PUBLIC_BASE_URL && env.PUBLIC_BASE_URL !== PLACEHOLDER_BASE_URL) {
    throw new Error('PUBLIC_BASE_URL 을 둔 서버는 MAIL_PRESET=mailpit 으로 시작하지 않는다');
  }

  const host = env.MAIL_HOST || (p.host ? p.host(env) : required(env, 'MAIL_HOST'));
  const port = env.MAIL_PORT ? positive(env.MAIL_PORT, 'MAIL_PORT') : (p.port ?? positive(required(env, 'MAIL_PORT'), 'MAIL_PORT'));
  if (port > 65535) throw new Error('환경 변수 MAIL_PORT 는 65535 이하다');
  const tls = env.MAIL_TLS || p.tls || required(env, 'MAIL_TLS');
  if (tls !== 'tls' && tls !== 'starttls' && tls !== 'none') throw new Error('MAIL_TLS 는 tls·starttls·none 가운데 하나다');
  if (tls === 'none' && preset !== 'mailpit' && preset !== 'custom') throw new Error('MAIL_TLS=none 은 mailpit 과 custom 에서만 쓴다');

  let auth: MailConfig['auth'] = null;
  if (typeof p.auth === 'object') auth = { user: p.auth.fixed, password: required(env, 'MAIL_PASSWORD') };
  else if (p.auth === 'account' || (p.auth === 'optional' && (env.MAIL_USER || env.MAIL_PASSWORD))) {
    auth = { user: required(env, 'MAIL_USER'), password: required(env, 'MAIL_PASSWORD') };
  }

  let from = env.MAIL_FROM || p.from?.(auth?.user ?? '') || required(env, 'MAIL_FROM');
  if (preset === 'naver') from = naverAddress(from);
  if (!isMailAddress(from)) throw new Error('MAIL_FROM 은 주소 하나(ASCII)여야 한다');

  return { preset, host, port, tls, auth, from, dailyCap: env.MAIL_DAILY_CAP ? positive(env.MAIL_DAILY_CAP, 'MAIL_DAILY_CAP') : 90 };
}
