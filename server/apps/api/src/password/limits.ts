import { createHash } from 'node:crypto';
import { isIPv6 } from 'node:net';
import type { Redis } from 'ioredis';
import { ApiError } from '../http.js';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** 다시 보내기까지. */
const SEND_GAP_MS = MINUTE;

// KEYS: 마지막으로 보낸 시각. ARGV: 지금, 간격. 남은 ms 를, 보낼 수 있으면 0 을 준다.
const GAP = `
local last = redis.call('get', KEYS[1])
if last and tonumber(ARGV[1]) - tonumber(last) < tonumber(ARGV[2]) then
  return tonumber(ARGV[2]) - (tonumber(ARGV[1]) - tonumber(last))
end
redis.call('set', KEYS[1], ARGV[1], 'px', ARGV[2])
return 0
`;

/** 키에는 주소를 그대로 적지 않는다. */
const digest = (s: string): string => createHash('sha256').update(s).digest('base64url');

/** 횟수를 세는 단위의 주소: IPv6 는 /64 로 묶고, IPv4 를 담은 꼴은 IPv4 로 센다. */
export function clientKey(ip: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  if (!isIPv6(ip)) return ip;
  const [head, tail] = ip.split('%')[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

export const tooMany = (waitSeconds: number): ApiError =>
  new ApiError(429, 'rate_limited', '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: waitSeconds }, { 'retry-after': String(waitSeconds) });

/** 로그인의 횟수 제한(명세 09 §5). Redis 에 세어 api 를 다시 띄워도 남는다. */
export class AuthLimits {
  constructor(
    private readonly redis: Redis,
    private readonly now: () => number,
  ) {}

  /** 고정 창에서 한 번 센다. 넘었으면 남은 초, 아니면 null. */
  async hit(name: string, id: string, max: number, windowMs: number): Promise<number | null> {
    const t = this.now();
    const window = Math.floor(t / windowMs);
    const key = `pickle:auth:${name}:${window}:${digest(id)}`;
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.pexpire(key, windowMs);
    return count > max ? Math.ceil(((window + 1) * windowMs - t) / 1000) : null;
  }

  async check(name: string, id: string, max: number, windowMs: number): Promise<void> {
    const wait = await this.hit(name, id, max, windowMs);
    if (wait !== null) throw tooMany(wait);
  }

  /** 주소의 하루 시도. IP 마다 `max` 를 두고, 주소 전체에는 더 큰 상한을 둔다: 남의 시도가 주인을 바로 막지 않는다. */
  async checkAddressDay(name: string, email: string, ip: string, max: number): Promise<void> {
    await this.check(name, `${email} ${ip}`, max, DAY);
    await this.check(`${name}-all`, email, max * 10, DAY);
  }

  /** 확인 코드 메일 하나를 보낼 몫. 없으면 남은 초. */
  async sendWait(email: string, ip: string): Promise<number | null> {
    const byIp = await this.hit('send-ip', ip, 30, HOUR);
    if (byIp !== null) return byIp;
    const gapKey = `pickle:auth:gap:${digest(email)}`;
    const last = await this.redis.get(gapKey);
    const left = last === null ? 0 : SEND_GAP_MS - (this.now() - Number(last));
    if (left > 0) return Math.ceil(left / 1000);
    // 한 IP 가 한 주소의 하루 몫을 다 쓰지 못한다. 여기서 막힌 요청은 주소의 간격도 쓰지 않는다.
    const byFrom = await this.hit('send-day-from', `${email} ${ip}`, 6, DAY);
    if (byFrom !== null) return byFrom;
    const gap = (await this.redis.eval(GAP, 1, gapKey, this.now(), SEND_GAP_MS)) as number;
    if (gap > 0) return Math.ceil(gap / 1000);
    return (await this.hit('send-hour', email, 5, HOUR)) ?? (await this.hit('send-day', email, 10, DAY));
  }

  /** 초대 하나로는 주소 3개, 메일 5통까지 시작한다. */
  async startWithInvite(inviteId: string, email: string): Promise<boolean> {
    const addresses = `pickle:auth:invite-addr:${inviteId}`;
    const mails = `pickle:auth:invite-mail:${inviteId}`;
    const ttl = 30 * 24 * 3600;
    const added = await this.redis.sadd(addresses, digest(email));
    await this.redis.expire(addresses, ttl);
    if ((await this.redis.scard(addresses)) > 3) {
      if (added) await this.redis.srem(addresses, digest(email));
      return false;
    }
    const count = await this.redis.incr(mails);
    await this.redis.expire(mails, ttl);
    return count <= 5;
  }
}
