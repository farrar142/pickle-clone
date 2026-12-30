import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import { publishTransfer, transferKey as keyOf, transferTakenAt, transferTakenKey } from '@pickle/events';
import { and, eq } from 'drizzle-orm';
import { authIdentities, type Db } from '@pickle/db';
import type { NoticeMailJob } from '@pickle/queues';
import type { MailService } from './mail/service.js';
import { userLocale } from '@pickle/events';
import { keyTakenMail, mailIn } from './password/codes.js';

/** 보관함 키 옮기기(명세 13)의 요청. 계정마다 하나이고 Redis 에만 TTL 로 둔다. */

export const WAITING_MS = 40_000;
export const CLAIMED_MS = 120_000;
/** 꺼낸 표시를 두는 시간. 알림 job 의 재시도보다 길다. */
const TAKEN_TTL_SECONDS = 86_400;

export interface SealedKey {
  keyId: string;
  enc: string;
  ct: string;
}

export interface TransferRequest {
  id: string;
  state: 'waiting' | 'claimed' | 'sealed';
  /** 요청을 만든 세션(새 기기). */
  creator: string;
  claimer?: string;
  /** 새 기기가 알려 준 모델 이름. */
  model: string;
  signedInAt: number;
  /** 만든 쪽의 네트워크(`clientKey`). */
  network: string;
  expiresAt: number;
  sealed?: SealedKey;
}

/** 저장한 요청 가운데 아직 살아 있는 것. 만료는 서버 시각(ARGV[1])으로 잰다. */
const LIVE = `
local raw = redis.call('get', KEYS[1])
local rec = raw and cjson.decode(raw) or nil
if rec and rec.expiresAt <= tonumber(ARGV[1]) then rec = nil end
`;

// ARGV: 지금, 새 요청, TTL. 반환: {'busy'} 또는 {'ok', 앞의 요청|''}.
const CREATE = `${LIVE}
local next = cjson.decode(ARGV[2])
if rec and rec.state ~= 'waiting' and rec.creator == next.creator then return {'busy'} end
redis.call('set', KEYS[1], ARGV[2], 'PX', ARGV[3])
return {'ok', rec and raw or ''}
`;

// ARGV: 지금, id, 세션, 확인 중 시간.
const CLAIM = `${LIVE}
if not rec or rec.id ~= ARGV[2] then return {'gone'} end
if rec.creator == ARGV[3] then return {'own'} end
if rec.claimer == ARGV[3] then return {'ok', raw} end
if rec.state ~= 'waiting' then return {'taken'} end
rec.state = 'claimed'
rec.claimer = ARGV[3]
rec.expiresAt = tonumber(ARGV[1]) + tonumber(ARGV[4])
redis.call('set', KEYS[1], cjson.encode(rec), 'PX', ARGV[4])
return {'ok', cjson.encode(rec)}
`;

// ARGV: 지금, id, 세션, 봉인.
const UPLOAD = `${LIVE}
if not rec or rec.id ~= ARGV[2] or rec.claimer ~= ARGV[3] then return {'gone'} end
local sealed = cjson.decode(ARGV[4])
if rec.state == 'sealed' and rec.sealed.keyId == sealed.keyId and rec.sealed.enc == sealed.enc and rec.sealed.ct == sealed.ct then return {'ok'} end
if rec.state ~= 'claimed' then return {'taken'} end
rec.state = 'sealed'
rec.sealed = sealed
redis.call('set', KEYS[1], cjson.encode(rec), 'KEEPTTL')
return {'ok'}
`;

// ARGV: 지금, id, 세션.
const PEEK = `${LIVE}
if not rec or rec.id ~= ARGV[2] or rec.creator ~= ARGV[3] then return {'gone'} end
if rec.state ~= 'sealed' then return {'pending', rec.state} end
return {'ok', raw}
`;

// KEYS[2]: 꺼낸 표시. ARGV: 지금, id, 세션, 표시의 TTL(초). 봉인한 값은 꺼내며 지운다.
const TAKE = `${LIVE}
if not rec or rec.id ~= ARGV[2] or rec.creator ~= ARGV[3] or rec.state ~= 'sealed' then return {'gone'} end
redis.call('del', KEYS[1])
redis.call('set', KEYS[2], ARGV[1], 'EX', ARGV[4])
return {'ok', raw}
`;

// ARGV: 지금, id, 세션.
const CANCEL = `${LIVE}
if not rec or rec.id ~= ARGV[2] or (rec.creator ~= ARGV[3] and rec.claimer ~= ARGV[3]) then return {'gone'} end
redis.call('del', KEYS[1])
return {'ok'}
`;

/** 상태는 이미 바뀌었다. 신호를 못 보내도 요청은 성공이고, 새 기기는 다시 붙을 때 내려받기로 안다. */
const signal = (redis: Redis, userId: string, id: string, state: 'claimed' | 'sealed' | 'cancelled', now?: number) =>
  publishTransfer(redis, userId, id, state, now === undefined ? undefined : new Date(now)).catch((e: unknown) => console.error(JSON.stringify({ event: 'transfer_signal_failed', error: (e as Error).name })));

const run = async (redis: Redis, script: string, userId: string, ...args: Array<string | number>) => (await redis.eval(script, 1, keyOf(userId), ...args)) as string[];

export async function createTransfer(
  redis: Redis,
  userId: string,
  now: number,
  o: Pick<TransferRequest, 'creator' | 'model' | 'signedInAt' | 'network'>,
): Promise<{ id: string; expiresAt: number } | 'busy'> {
  const rec: TransferRequest = { ...o, id: randomBytes(16).toString('base64url'), state: 'waiting', expiresAt: now + WAITING_MS };
  const [result, old] = await run(redis, CREATE, userId, now, JSON.stringify(rec), WAITING_MS);
  if (result === 'busy') return 'busy';
  if (old) {
    const before = JSON.parse(old) as TransferRequest;
    // 같은 기기가 QR 을 바꾼 것은 알리지 않는다.
    if (before.creator !== o.creator || before.state !== 'waiting') await signal(redis, userId, before.id, 'cancelled', now);
  }
  return { id: rec.id, expiresAt: rec.expiresAt };
}

export async function claimTransfer(redis: Redis, userId: string, now: number, id: string, sessionId: string): Promise<TransferRequest | 'gone' | 'own' | 'taken'> {
  const [result, raw] = await run(redis, CLAIM, userId, now, id, sessionId, CLAIMED_MS);
  if (result !== 'ok') return result as 'gone' | 'own' | 'taken';
  await signal(redis, userId, id, 'claimed', now);
  return JSON.parse(raw!) as TransferRequest;
}

export async function uploadTransfer(redis: Redis, userId: string, now: number, id: string, sessionId: string, sealed: SealedKey): Promise<'ok' | 'gone' | 'taken'> {
  const [result] = await run(redis, UPLOAD, userId, now, id, sessionId, JSON.stringify(sealed));
  if (result === 'ok') await signal(redis, userId, id, 'sealed', now);
  return result as 'ok' | 'gone' | 'taken';
}

type Sealed = TransferRequest & { sealed: SealedKey };

export async function peekTransfer(redis: Redis, userId: string, now: number, id: string, sessionId: string): Promise<Sealed | { pending: 'waiting' | 'claimed' } | 'gone'> {
  const [result, value] = await run(redis, PEEK, userId, now, id, sessionId);
  if (result === 'pending') return { pending: value as 'waiting' | 'claimed' };
  return result === 'ok' ? (JSON.parse(value!) as Sealed) : 'gone';
}

/** `peekTransfer` 가 봉인된 것을 본 뒤에 부른다. */
export async function takeTransfer(redis: Redis, userId: string, now: number, id: string, sessionId: string): Promise<Sealed | 'gone'> {
  const [result, value] = (await redis.eval(TAKE, 2, keyOf(userId), transferTakenKey(id), now, id, sessionId, TAKEN_TTL_SECONDS)) as string[];
  return result === 'ok' ? (JSON.parse(value!) as Sealed) : 'gone';
}

export async function cancelTransfer(redis: Redis, userId: string, now: number, id: string, sessionId: string): Promise<boolean> {
  const [result] = await run(redis, CANCEL, userId, now, id, sessionId);
  if (result !== 'ok') return false;
  await signal(redis, userId, id, 'cancelled', now);
  return true;
}

/** 로그아웃·세션 끊기·새 키: 그 사용자의 요청과 봉인한 값을 지운다. */
export async function clearTransfer(redis: Redis, userId: string): Promise<void> {
  const raw = await redis.getdel(keyOf(userId));
  if (raw) await signal(redis, userId, (JSON.parse(raw) as TransferRequest).id, 'cancelled');
}

/** 알림 메일 job. 꺼내지 않고 끝난 요청이면 보내지 않고, 던지면 큐가 다시 한다. */
export async function sendKeyTakenMail(o: { db: Db; redis: Redis; mail: MailService }, { userId, requestId }: NoticeMailJob): Promise<void> {
  const at = await transferTakenAt(o.redis, userId, requestId);
  if (at === null) return;
  if (at === 'pending') throw new Error('transfer_pending');
  const [identity] = await o.db.select({ email: authIdentities.subject }).from(authIdentities).where(and(eq(authIdentities.userId, userId), eq(authIdentities.provider, 'password'))).limit(1);
  if (!identity) return;
  if (!(await o.mail.reserve('notice')) || !(await o.mail.deliver(mailIn(await userLocale(o.db, userId), keyTakenMail(identity.email)), { purpose: 'notice', userId }))) throw new Error('mail_not_sent');
}
