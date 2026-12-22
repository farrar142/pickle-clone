// 저장 항목의 요청 검사와 쓰기. 알지 못하는 필드는 거절해 값 평문이 실려 올 자리를 두지 않는다.
import { sql } from 'drizzle-orm';
import { vaultItems, type DbExecutor } from '@pickle/db';
import { itemBindBytes, verifyVaultSignature, type SaveItemRequest, type VaultRecord } from '@pickle/vault';
import { ApiError } from './http.js';
import { isStorableSite } from './vaultSite.js';

export const badRequest = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');

export interface VaultOwner {
  userId: string;
  keyId: string;
  signPk: string;
}

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const onlyKeys = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).every((k) => keys.includes(k));

const RECORD_KEYS = ['v', 'id', 'user_id', 'key_id', 'custody', 'kind', 'provider', 'nonce', 'ct'] as const;
const B64 = /^[A-Za-z0-9+/_-]+={0,2}$/;
const RECORD_ID = /^[A-Za-z0-9_-]{8,128}$/;
/** 저장 값 12,000바이트를 봉한 `ct` 의 b64 보다 넉넉히. */
const MAX_CT = 24_000;

function parseRecord(raw: unknown, owner: VaultOwner, kind: VaultRecord['kind']): VaultRecord {
  if (!isObject(raw) || !onlyKeys(raw, RECORD_KEYS)) throw badRequest();
  const { v, id, user_id, key_id, custody, nonce, ct, provider } = raw;
  if (v !== 1 || custody !== 'enclave' || provider !== 'vault' || raw.kind !== kind) throw badRequest();
  if (typeof id !== 'string' || !RECORD_ID.test(id) || user_id !== owner.userId) throw badRequest();
  if (key_id !== owner.keyId) throw new ApiError(409, 'key_mismatch', '암호화 키가 달라요.');
  if (typeof nonce !== 'string' || nonce.length > 64 || !B64.test(nonce)) throw badRequest();
  if (typeof ct !== 'string' || ct.length > MAX_CT || !B64.test(ct)) throw badRequest();
  return raw as unknown as VaultRecord;
}

export interface LoginItem {
  site: string;
  username: string;
  record: VaultRecord;
  totpRecord: VaultRecord | null;
  bind: string;
}

const LOGIN_KEYS = ['kind', 'record', 'totpRecord', 'bind', 'site', 'username', 'allowPlain'] as const;

/** 로그인 항목만 받는다. 카드·비밀 정보는 #236. */
export function parseLoginItem(body: unknown, owner: VaultOwner): LoginItem {
  if (!isObject(body) || body.kind !== 'login' || !onlyKeys(body, LOGIN_KEYS)) throw badRequest();
  const { site, username, bind, allowPlain } = body as Partial<Record<keyof SaveItemRequest, unknown>>;
  if (allowPlain !== undefined && allowPlain !== false) throw badRequest();
  if (typeof site !== 'string' || !isStorableSite(site)) throw badRequest();
  if (typeof username !== 'string' || username.length === 0 || username.length > 320) throw badRequest();
  const record = parseRecord(body.record, owner, 'vault_secret');
  const totpRecord = body.totpRecord === undefined ? null : parseRecord(body.totpRecord, owner, 'vault_totp');
  const binding = itemBindBytes({ userId: owner.userId, recordIds: [record.id, ...(totpRecord ? [totpRecord.id] : [])], sites: [site], allowPlain: false });
  if (typeof bind !== 'string' || !verifyVaultSignature(owner.signPk, binding, bind)) throw new ApiError(400, 'bad_bind', '서명이 맞지 않아요.');
  return { site, username, record, totpRecord, bind };
}

/** (사용자, 사이트, 아이디)가 같으면 덮어쓴다. */
export async function upsertLogin(db: DbExecutor, owner: VaultOwner, item: LoginItem, at: Date): Promise<string> {
  const content = { keyId: owner.keyId, record: item.record, totpRecord: item.totpRecord, bind: item.bind, updatedAt: at };
  const [row] = await db
    .insert(vaultItems)
    .values({ userId: owner.userId, kind: 'login', site: item.site, username: item.username, ...content })
    .onConflictDoUpdate({ target: [vaultItems.userId, vaultItems.site, vaultItems.username], targetWhere: sql`${vaultItems.kind} = 'login'`, set: content })
    .returning({ id: vaultItems.id });
  return row!.id;
}
