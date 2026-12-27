import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import { publishTransfer } from '@pickle/events';

/** 보관함 키 옮기기(명세 13)의 요청. 계정마다 하나이고 Redis 에만 TTL 로 둔다. */

export const WAITING_MS = 40_000;
export const CLAIMED_MS = 120_000;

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

const keyOf = (userId: string) => `pickle:vault:transfer:${userId}`;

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
if rec.state ~= 'claimed' then return {'taken'} end
rec.state = 'sealed'
rec.sealed = cjson.decode(ARGV[4])
redis.call('set', KEYS[1], cjson.encode(rec), 'KEEPTTL')
return {'ok'}
`;

// ARGV: 지금, id, 세션. 봉인한 값은 꺼내며 지운다.
const TAKE = `${LIVE}
if not rec or rec.id ~= ARGV[2] or rec.creator ~= ARGV[3] then return {'gone'} end
if rec.state ~= 'sealed' then return {'pending', rec.state} end
redis.call('del', KEYS[1])
return {'ok', raw}
`;

// ARGV: 지금, id, 세션.
const CANCEL = `${LIVE}
if not rec or rec.id ~= ARGV[2] or (rec.creator ~= ARGV[3] and rec.claimer ~= ARGV[3]) then return {'gone'} end
redis.call('del', KEYS[1])
return {'ok'}
`;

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
    if (before.creator !== o.creator || before.state !== 'waiting') await publishTransfer(redis, userId, before.id, 'cancelled', new Date(now));
  }
  return { id: rec.id, expiresAt: rec.expiresAt };
}

export async function claimTransfer(redis: Redis, userId: string, now: number, id: string, sessionId: string): Promise<TransferRequest | 'gone' | 'own' | 'taken'> {
  const [result, raw] = await run(redis, CLAIM, userId, now, id, sessionId, CLAIMED_MS);
  if (result !== 'ok') return result as 'gone' | 'own' | 'taken';
  await publishTransfer(redis, userId, id, 'claimed', new Date(now));
  return JSON.parse(raw!) as TransferRequest;
}

export async function uploadTransfer(redis: Redis, userId: string, now: number, id: string, sessionId: string, sealed: SealedKey): Promise<'ok' | 'gone' | 'taken'> {
  const [result] = await run(redis, UPLOAD, userId, now, id, sessionId, JSON.stringify(sealed));
  if (result === 'ok') await publishTransfer(redis, userId, id, 'sealed', new Date(now));
  return result as 'ok' | 'gone' | 'taken';
}

export async function takeTransfer(
  redis: Redis,
  userId: string,
  now: number,
  id: string,
  sessionId: string,
): Promise<(TransferRequest & { sealed: SealedKey }) | { pending: 'waiting' | 'claimed' } | 'gone'> {
  const [result, value] = await run(redis, TAKE, userId, now, id, sessionId);
  if (result === 'pending') return { pending: value as 'waiting' | 'claimed' };
  return result === 'ok' ? (JSON.parse(value!) as TransferRequest & { sealed: SealedKey }) : 'gone';
}

export async function cancelTransfer(redis: Redis, userId: string, now: number, id: string, sessionId: string): Promise<boolean> {
  const [result] = await run(redis, CANCEL, userId, now, id, sessionId);
  if (result !== 'ok') return false;
  await publishTransfer(redis, userId, id, 'cancelled', new Date(now));
  return true;
}

/** 로그아웃·세션 끊기·새 키: 그 사용자의 요청과 봉인한 값을 지운다. */
export async function clearTransfer(redis: Redis, userId: string): Promise<void> {
  const raw = await redis.getdel(keyOf(userId));
  if (raw) await publishTransfer(redis, userId, (JSON.parse(raw) as TransferRequest).id, 'cancelled');
}
