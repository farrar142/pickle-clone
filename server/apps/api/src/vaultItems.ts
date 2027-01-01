// 저장 항목의 요청 검사와 쓰기. 알지 못하는 필드는 거절해 값 평문이 실려 올 자리를 두지 않는다.
import { and, eq, sql } from 'drizzle-orm';
import { vaultCardSites, vaultItems, type DbExecutor } from '@pickle/db';
import { itemBindBytes, verifyVaultSignature, VAULT_LIMITS, type CardPublic, type VaultRecord } from '@pickle/vault';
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

export function parseRecord(raw: unknown, owner: VaultOwner, kind: VaultRecord['kind'], holder: VaultRecord['provider'] = 'vault'): VaultRecord {
  if (!isObject(raw) || !onlyKeys(raw, RECORD_KEYS)) throw badRequest();
  const { v, id, user_id, key_id, custody, nonce, ct, provider } = raw;
  if (v !== 1 || custody !== 'enclave' || provider !== holder || raw.kind !== kind) throw badRequest();
  if (typeof id !== 'string' || !RECORD_ID.test(id) || user_id !== owner.userId) throw badRequest();
  if (key_id !== owner.keyId) throw new ApiError(409, 'key_mismatch', '암호화 키가 달라요.');
  if (typeof nonce !== 'string' || nonce.length > 64 || !B64.test(nonce)) throw badRequest();
  if (typeof ct !== 'string' || ct.length > MAX_CT || !B64.test(ct)) throw badRequest();
  return raw as unknown as VaultRecord;
}

interface ItemCommon {
  record: VaultRecord;
}
export type LoginItem = ItemCommon & { kind: 'login'; site: string; username: string; totpRecord: VaultRecord | null; bind: string };
export type SecretItem = ItemCommon & { kind: 'secret'; label: string; sites: string[]; allowPlain: boolean; bind: string };
export type CardItem = ItemCommon & { kind: 'card'; card: CardPublic };
/** 개인 정보(주소·전화): 피클이 일에 필요할 때 읽는다. 사이트를 정하지 않는다. */
export type InfoItem = ItemCommon & { kind: 'info'; label: string; bind: string };
export type Item = LoginItem | SecretItem | CardItem | InfoItem;

const KEYS = {
  login: ['kind', 'record', 'totpRecord', 'bind', 'site', 'username', 'allowPlain'],
  secret: ['kind', 'record', 'bind', 'label', 'sites', 'allowPlain'],
  card: ['kind', 'record', 'card'],
  info: ['kind', 'record', 'bind', 'label'],
} as const;

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

function checkBind(bind: unknown, owner: VaultOwner, recordIds: string[], sites: string[], allowPlain: boolean): string {
  if (typeof bind !== 'string' || !verifyVaultSignature(owner.signPk, itemBindBytes({ userId: owner.userId, recordIds, sites, allowPlain }), bind)) {
    throw new ApiError(400, 'bad_bind', '서명이 맞지 않아요.');
  }
  return bind;
}

/** 나라마다 꼴이 달라 글자·숫자·공백·붙임표만 본다. */
const CARD_ZIP = /^[A-Za-z0-9][A-Za-z0-9 -]{0,15}$/;

function parseCard(raw: unknown): CardPublic {
  if (!isObject(raw) || !onlyKeys(raw, ['last4', 'exp', 'holder', 'zip'])) throw badRequest();
  const { last4, exp, holder, zip } = raw;
  if (typeof last4 !== 'string' || !/^\d{4}$/.test(last4)) throw badRequest();
  if (typeof exp !== 'string' || !/^(0[1-9]|1[0-2])\/(\d{2}|\d{4})$/.test(exp)) throw badRequest();
  if (!isText(holder, 100)) throw badRequest();
  if (zip !== undefined && (typeof zip !== 'string' || !CARD_ZIP.test(zip))) throw badRequest();
  return { last4, exp, holder, ...(zip ? { zip } : {}) };
}

export function parseItem(body: unknown, owner: VaultOwner): Item {
  if (!isObject(body)) throw badRequest();
  const { kind } = body;
  if (kind !== 'login' && kind !== 'secret' && kind !== 'card' && kind !== 'info') throw badRequest();
  if (!onlyKeys(body, KEYS[kind])) throw badRequest();
  if (kind === 'card') return { kind, record: parseRecord(body.record, owner, 'vault_card'), card: parseCard(body.card) };
  const record = parseRecord(body.record, owner, 'vault_secret');
  if (kind === 'info') {
    if (!isText(body.label, 80)) throw badRequest();
    return { kind, label: body.label, record, bind: checkBind(body.bind, owner, [record.id], [], false) };
  }
  if (kind === 'secret') {
    const { label, sites, allowPlain = false } = body;
    if (!isText(label, 80) || typeof allowPlain !== 'boolean') throw badRequest();
    // 빈 목록은 「특정 사이트에서만 사용」을 끈 것이다. 앱은 기록을 `"any"` 로 봉한다.
    if (!Array.isArray(sites) || sites.length > VAULT_LIMITS.secretSites) throw badRequest();
    if (!sites.every((s): s is string => typeof s === 'string' && isStorableSite(s)) || new Set(sites).size !== sites.length) throw badRequest();
    return { kind, label, sites, allowPlain, record, bind: checkBind(body.bind, owner, [record.id], sites, allowPlain) };
  }
  const { site, username, allowPlain } = body;
  if (allowPlain !== undefined && allowPlain !== false) throw badRequest();
  if (typeof site !== 'string' || !isStorableSite(site)) throw badRequest();
  if (!isText(username, 320)) throw badRequest();
  const totpRecord = body.totpRecord === undefined ? null : parseRecord(body.totpRecord, owner, 'vault_totp');
  const bind = checkBind(body.bind, owner, [record.id, ...(totpRecord ? [totpRecord.id] : [])], [site], false);
  return { kind, site, username, record, totpRecord, bind };
}

const columns = (owner: VaultOwner, item: Item, at: Date) => ({
  keyId: owner.keyId,
  record: item.record,
  updatedAt: at,
  ...(item.kind === 'login' ? { site: item.site, username: item.username, totpRecord: item.totpRecord, bind: item.bind } : {}),
  ...(item.kind === 'secret' ? { label: item.label, sites: item.sites, allowPlain: item.allowPlain, bind: item.bind } : {}),
  ...(item.kind === 'info' ? { label: item.label, sites: [], bind: item.bind } : {}),
  ...(item.kind === 'card' ? { cardLast4: item.card.last4, cardExp: item.card.exp, cardHolder: item.card.holder, cardZip: item.card.zip ?? null } : {}),
});

/** 기록을 바꾼다. 기록이 달라지면 확인한 곳은 새 카드의 것이 아니므로 지운다. 트랜잭션 안에서 부른다. */
export async function updateItem(tx: DbExecutor, owner: VaultOwner, itemId: string, item: Item, at: Date): Promise<void> {
  const [old] = await tx.select({ record: vaultItems.record }).from(vaultItems).where(eq(vaultItems.id, itemId)).for('update').limit(1);
  await tx.update(vaultItems).set(columns(owner, item, at)).where(eq(vaultItems.id, itemId));
  const before = old?.record as VaultRecord | undefined;
  if (before && (before.id !== item.record.id || before.ct !== item.record.ct)) await tx.delete(vaultCardSites).where(eq(vaultCardSites.itemId, itemId));
}

/**
 * 로그인은 (사용자, 사이트, 아이디)가 같으면 덮어쓴다. 카드·비밀 정보는 같은 기록 id 면 같은 저장이다(재전송).
 * 트랜잭션 안에서 부른다.
 */
export async function saveItem(tx: DbExecutor, owner: VaultOwner, item: Item, at: Date): Promise<string> {
  if (item.kind === 'login') {
    const [row] = await tx
      .insert(vaultItems)
      .values({ userId: owner.userId, kind: item.kind, ...columns(owner, item, at) })
      .onConflictDoUpdate({ target: [vaultItems.userId, vaultItems.site, vaultItems.username], targetWhere: sql`${vaultItems.kind} = 'login'`, set: columns(owner, item, at) })
      .returning({ id: vaultItems.id });
    return row!.id;
  }
  // 재전송은 앞의 것이 끝나기 전에도 온다. 같은 기록의 저장은 차례로 한다.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`pickle:vault-item:${owner.userId}:${item.record.id}`}))`);
  const [same] = await tx
    .select({ id: vaultItems.id })
    .from(vaultItems)
    .where(and(eq(vaultItems.userId, owner.userId), eq(vaultItems.kind, item.kind), sql`${vaultItems.record}->>'id' = ${item.record.id}`))
    .limit(1);
  if (same) {
    await updateItem(tx, owner, same.id, item, at);
    return same.id;
  }
  const [row] = await tx.insert(vaultItems).values({ userId: owner.userId, kind: item.kind, ...columns(owner, item, at) }).returning({ id: vaultItems.id });
  return row!.id;
}
