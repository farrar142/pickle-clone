import type { Redis } from 'ioredis';

/** 외부 간편결제(명세 21 §9). 카드는 그 서비스가 갖고 있고 번호는 서버에 오지 않는다. 구현이 없으면 화면에 내놓지 않는다. */
export interface PaymentWallet {
  /** 화면에 보이는 서비스 이름. */
  readonly name: string;
  status(userId: string): Promise<{ connected: boolean }>;
  /** 연결을 시작한다. `url` 이 있으면 사용자가 거기서 마친다. */
  connect(userId: string): Promise<{ url: string | null }>;
  /** 결제 한 건의 승인을 받는다. 결제마다 부른다. */
  approve(userId: string, payment: WalletPayment): Promise<'approved' | 'declined' | 'not_connected'>;
}

export interface WalletPayment {
  /** 같은 결제를 두 번 묻지 않는 값. */
  requestId: string;
  title: string;
  lines: string[];
}

/** 결제 한 건의 승인 결과. 승인이 아니면 결제하지 않는다. */
export type WalletResult = 'approved' | 'declined' | 'timeout';

/** 승인을 기다리는 시간. */
export const WALLET_APPROVAL_MS = 3 * 60_000;

/** 결제 카드에 서버가 더하는 선택지의 이름. */
export function walletOptionLabel(name: string, locale: string | null | undefined): string {
  if (locale?.startsWith('en')) return `Pay with ${name}`;
  if (locale?.startsWith('ja')) return `${name}で支払う`;
  if (locale === 'zh-Hant') return `用 ${name} 付款`;
  if (locale === 'tr') return `${name} ile öde`;
  return `${name} 결제`;
}

/** 고른 선택지가 간편결제인가. */
export const picksWallet = (options: unknown, optionId: string | null): boolean => !!(options as Array<{ id: string; wallet?: boolean }>).find((o) => o.id === optionId)?.wallet;

/** 간편결제를 골랐는데 승인을 받지 못했다(아직 받지 않은 것도). */
export const walletRefused = (r: { options: unknown; optionId: string | null; press: { wallet?: WalletResult } | null }): boolean => picksWallet(r.options, r.optionId) && r.press?.wallet !== 'approved';

/** 승인을 묻는다. 시간 안에 답이 없거나 묻지 못하면 승인이 아니다. */
export async function approveWallet(wallet: PaymentWallet, userId: string, payment: WalletPayment, timeoutMs: number = WALLET_APPROVAL_MS): Promise<WalletResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'timeout'>((resolve) => (timer = setTimeout(() => resolve('timeout'), timeoutMs)));
  try {
    const got = await Promise.race([wallet.approve(userId, payment), late]);
    return got === 'not_connected' ? 'declined' : got;
  } catch {
    return 'declined';
  } finally {
    clearTimeout(timer);
  }
}

/** 스텁 지갑이 연결한 계정을 두는 곳. */
interface StubLinks {
  has(userId: string): Promise<boolean>;
  add(userId: string): Promise<unknown>;
}

const memoryLinks = (): StubLinks => {
  const users = new Set<string>();
  return { has: async (userId) => users.has(userId), add: async (userId) => users.add(userId) };
};

/** 시험·개발용. */
export class StubPaymentWallet implements PaymentWallet {
  readonly asked: (WalletPayment & { userId: string })[] = [];
  /** 다음 승인의 답. */
  answer: 'approved' | 'declined' = 'approved';
  private readonly answered = new Map<string, 'approved' | 'declined'>();

  constructor(
    private readonly links: StubLinks = memoryLinks(),
    readonly name = '간편결제 스텁',
  ) {}

  async status(userId: string) {
    return { connected: await this.links.has(userId) };
  }

  async connect(userId: string) {
    await this.links.add(userId);
    return { url: null };
  }

  async approve(userId: string, payment: WalletPayment) {
    if (!(await this.links.has(userId))) return 'not_connected' as const;
    const key = `${userId}:${payment.requestId}`;
    const before = this.answered.get(key);
    if (before) return before;
    this.asked.push({ ...payment, userId });
    this.answered.set(key, this.answer);
    return this.answer;
  }
}

/** 환경값의 스텁은 연결을 Redis 에 두어 API 가 연결한 것을 worker 가 본다. */
function redisStubWallet(redis: Redis): PaymentWallet {
  const key = 'wallet:stub:connected';
  return new StubPaymentWallet({ has: async (userId) => (await redis.sismember(key, userId)) === 1, add: (userId) => redis.sadd(key, userId) }, 'Stub Pay');
}

/** 환경값의 이름마다 하나. 업체를 더하면 여기에 이름을 더한다. */
const PROVIDERS: Record<string, (env: NodeJS.ProcessEnv, redis: Redis) => PaymentWallet> = { stub: (_, redis) => redisStubWallet(redis) };

/** `WALLET_PROVIDER` 가 없거나 모르는 이름이면 undefined 이고, 간편결제는 보이지 않는다. */
export function walletProvider(env: NodeJS.ProcessEnv, redis: Redis): PaymentWallet | undefined {
  const name = env.WALLET_PROVIDER?.trim() ?? '';
  return Object.hasOwn(PROVIDERS, name) ? PROVIDERS[name]!(env, redis) : undefined;
}
