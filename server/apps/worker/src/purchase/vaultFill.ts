/** `vault_fill`(셋째 조각 명세 §5·§7): 항목의 키·서명·사이트·칸, 카드는 넣는 곳의 확인까지 본 뒤에만 `release` 하고 칸에 넣는다. */
import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import type { VaultFillInput } from '@pickle/agent';
import { BrowserToolError, type ToolOutcome, type VaultComputer } from '@pickle/computer';
import { permissionRequests, tasks, vaultCardSites, vaultItems, vaultKeys, vaultOneTime, type Db } from '@pickle/db';
import { cardSiteBindBytes, itemBindBytes, itemSiteBindBytes, sameServiceSites, VaultError, verifyVaultSignature, type ReleaseField, type ReleaseSource, type SecretVault, type VaultRecord } from '@pickle/vault';
import { covered, pickedWallet, purchaseApproval } from '@pickle/core/purchase/purchase.js';
import { accessState, CARD_REJECTED_TEXT, SITE_REJECTED_TEXT, type InputRequest } from '@pickle/core/purchase/vaultInput.js';
import { CODE_MARK, discardOneTime, openAnywhere } from '@pickle/core/purchase/vaultAnywhere.js';

export { CODE_MARK, discardOneTime };

/** 「2초 뒤 한 번 더」. 시험에서 당긴다. */
export const VAULT_RETRY_MS = 2_000;

export const NOT_LISTED_TEXT = '저장된 비밀 목록에 없는 항목이다. 목록의 값을 쓰거나 request_login·request_card·request_secret 을 부른다.';
export const WRONG_FIELD_TEXT = '그 항목은 그 칸에 넣을 수 없다. 로그인은 password·totp(2단계 키가 있을 때), 카드는 card_number·card_cvc, 비밀 정보와 맡긴 값·인증번호는 value 다.';
export const OLD_KEY_TEXT = '옛 키로 저장한 항목이라 쓸 수 없다. 사용자에게 지우고 다시 저장해 달라고 하거나 입력 카드를 다시 띄운다.';
export const BAD_SIGNATURE_TEXT = '저장한 항목의 서명이 맞지 않아 넣지 않았다. 사용자에게 지우고 다시 저장해 달라고 한다.';
export const NEEDS_PERMISSION_TEXT = '확인한 곳이라 카드가 뜨지 않았고 구매 허락은 받지 않았다. 필요하면 `ask_permission` 을 부른 뒤 `purchase` 없이 다시 부른다';

const ACCESS_OFF_TEXT = '접근이 꺼져 있다. request_access 를 부른다.';

const errorText = (e: VaultError): string => {
  if (e.retryable) return '보안 서버를 쓸 수 없어 넣지 않았다. 여기서 멈추고 사용자에게 말한다.';
  switch (e.code) {
    case 'delegation_absent':
      return ACCESS_OFF_TEXT;
    case 'record_invalid':
    case 'key_mismatch':
      return OLD_KEY_TEXT;
    case 'one_time_absent':
      return '맡긴 값이 지워졌다. 다시 받는다.';
    default:
      return '지금은 이 값을 쓸 수 없다. 넣지 않았다. 여기서 멈추고 사용자에게 말한다.';
  }
};

/** 접근 기록에 남는 서버의 말. 작업 제목이 길면 제목을 줄여 한 일이 잘리지 않게 한다. */
export const contextText = (title: string, did: string, mark = ''): string => {
  const head = `${mark}「`;
  const end = `」 작업에서 ${did}`;
  return [...`${head}${[...title].slice(0, Math.max(0, 256 - [...head].length - [...end].length)).join('')}${end}`].slice(0, 256).join('');
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 값을 받은 프레임의 호스트. 상위 문서가 다르면 거친 곳으로 덧붙인다: 거친 가게만 적으면 결제 주소가 남지 않는다(#298). */
const filledAt = (site: { host: string; topHost: string }): string => (site.topHost && site.topHost !== site.host ? `${site.topHost}를 거쳐 ${site.host}` : site.host);


/** 단계 줄에 적는 값의 이름(조사까지). */
const NOUN = { password: '비밀번호를', value: '비밀 정보를', totp: '인증번호를', card_number: '카드 번호를', card_cvc: 'CVC를', code: '인증번호를' };

export interface VaultFillDeps {
  db: Db;
  vault: SecretVault;
  computer: VaultComputer;
  /** 작업 행의 값. 항목도 `release` 도 이 사용자의 것만 본다. */
  userId: string;
  taskId: string;
  title: string;
  /** 접근 기록의 말. 없으면 작업 제목과 사이트로 만든다. */
  context?: string;
  retryMs?: number;
  /** 사용자가 마지막으로 바꿔 말한 때: 그 앞의 구매 승인은 쓰지 않는다. */
  changedAt?: Date | null;
}

/** 처음 넣는 곳: 아무것도 풀지 않았고, 확인 카드를 띄워야 한다. */
export type VaultFillOutcome = ToolOutcome | { confirm: InputRequest };

interface Target {
  source: ReleaseSource;
  field: ReleaseField;
  /** 카드와 사이트를 정하지 않은 값은 `null`. */
  sites: string[] | null;
  allowPlain: boolean;
  noun: string;
  card?: { itemId: string; recordId: string; last4: string };
  /** 사이트를 정하지 않은 값: 넣는 곳마다 처음 한 번 확인을 받는다. 맡긴 값의 `recordId` 는 그 id 다. */
  anywhere?: { itemId: string; recordId: string; label: string; confirmed: Array<{ chain: string[]; bind: string }> | null };
  oneTime?: { id: string; keyId: string; code: boolean };
}

/** 항목·키·서명·칸을 확인한다. 넣을 수 없으면 모델에게 줄 글. */
async function targetOf(d: VaultFillDeps, input: VaultFillInput, signPk: string | undefined, keyId: string | undefined): Promise<Target | string> {
  const { field } = input;
  const release: ReleaseField = field === 'password' ? 'value' : field;
  const [item] = UUID.test(input.item) ? await d.db.select().from(vaultItems).where(and(eq(vaultItems.id, input.item), eq(vaultItems.userId, d.userId))).limit(1) : [];
  if (!item) {
    const [held] = await d.db.select().from(vaultOneTime).where(and(eq(vaultOneTime.id, input.item), eq(vaultOneTime.userId, d.userId), or(isNull(vaultOneTime.taskId), eq(vaultOneTime.taskId, d.taskId)), gt(vaultOneTime.expiresAt, new Date()))).limit(1);
    if (!held) return NOT_LISTED_TEXT;
    if (field !== 'value') return WRONG_FIELD_TEXT;
    if (held.keyId !== keyId) return OLD_KEY_TEXT;
    // 인증번호 칸은 가려지지 않은 입력칸이다. 맡긴 비밀 값은 가려진 칸에만 넣는다.
    const [code] = await d.db
      .select({ id: permissionRequests.id })
      .from(permissionRequests)
      .where(and(eq(permissionRequests.taskId, d.taskId), sql`${permissionRequests.vault}->>'form' = 'code'`, sql`${permissionRequests.vault}->>'itemId' = ${held.id}`))
      .limit(1);
    const anywhere = held.site === null ? { itemId: held.id, recordId: held.id, label: held.label, confirmed: held.confirmed } : undefined;
    return { source: { oneTime: { keyId: held.keyId, id: held.id } }, field: 'value', sites: held.site === null ? null : [held.site], allowPlain: !!code, noun: code ? NOUN.code : NOUN.value, oneTime: { id: held.id, keyId: held.keyId, code: !!code }, ...(anywhere ? { anywhere } : {}) };
  }
  if (item.kind === 'info') return '개인 정보는 vault_read 로 읽어 browser_type 으로 적는다.';
  const fits = item.kind === 'login' ? field === 'password' || (field === 'totp' && item.totpRecord !== null) : item.kind === 'card' ? field === 'card_number' || field === 'card_cvc' : field === 'value';
  if (!fits) return WRONG_FIELD_TEXT;
  if (!signPk || item.keyId !== keyId) return OLD_KEY_TEXT;
  const record = item.record as VaultRecord;
  if (item.kind === 'card') return { source: { record }, field: release, sites: null, allowPlain: false, noun: NOUN[field], card: { itemId: item.id, recordId: record.id, last4: item.cardLast4 ?? '????' } };
  const totp = item.totpRecord as VaultRecord | null;
  const sites = item.kind === 'login' ? (item.site ? [item.site] : []) : (item.sites ?? []);
  const bound = itemBindBytes({ userId: d.userId, recordIds: [record.id, ...(totp ? [totp.id] : [])], sites, allowPlain: item.allowPlain });
  if (!item.bind || !verifyVaultSignature(signPk, bound, item.bind)) return BAD_SIGNATURE_TEXT;
  const anywhere = item.kind === 'secret' && sites.length === 0 ? { itemId: item.id, recordId: record.id, label: item.label ?? '비밀 정보', confirmed: null } : undefined;
  return { source: { record: field === 'totp' ? totp! : record }, field: release, sites: anywhere ? null : item.kind === 'login' && item.site ? [item.site, ...sameServiceSites(item.site)] : sites, allowPlain: item.allowPlain, noun: NOUN[field], ...(anywhere ? { anywhere } : {}) };
}

const sameChain = (a: unknown, b: string[]): boolean => JSON.stringify(a) === JSON.stringify(b);

type ConfirmForm = 'card_site' | 'item_site';

/** 이 작업에서 거절한 곳은 어느 항목으로도 다시 묻지 않는다. */
async function refusedPlace(d: VaultFillDeps, form: ConfirmForm, chain: string[]): Promise<boolean> {
  const asked = await d.db.select({ vault: permissionRequests.vault }).from(permissionRequests).where(and(eq(permissionRequests.taskId, d.taskId), eq(permissionRequests.kind, 'vault')));
  return asked.some((r) => { const v = r.vault as { form: string; result: string | null; chain?: string[] }; return v.form === form && v.result === 'dismissed' && sameChain(v.chain, chain); });
}

/** 사용자가 이 항목을 이곳에 넣기로 서명한 적이 있는가. */
async function confirmedPlace(d: VaultFillDeps, signPk: string, itemId: string, recordId: string, chain: string[], bytes: typeof cardSiteBindBytes): Promise<boolean> {
  const places = await d.db.select().from(vaultCardSites).where(eq(vaultCardSites.itemId, itemId));
  return places.some((p) => sameChain(p.chain, chain) && verifyVaultSignature(signPk, bytes({ userId: d.userId, recordId, chain }), p.bind));
}

/** `vault_read`: 저장된 개인 정보를 읽어 모델에게 준다. 읽은 것은 접근 기록에 남는다. */
export async function vaultRead(d: { db: Db; vault: SecretVault; userId: string; taskId: string; now: Date; retryMs?: number | undefined }, input: unknown): Promise<{ ok: boolean; label: string; text: string }> {
  const ref = (input as { item?: unknown } | null)?.item;
  const itemId = typeof ref === 'string' && UUID.test(ref) ? ref : '';
  const failed = (text: string) => ({ ok: false, label: '개인 정보를 읽지 못했어요', text });
  const [item] = itemId ? await d.db.select({ label: vaultItems.label }).from(vaultItems).where(and(eq(vaultItems.id, itemId), eq(vaultItems.userId, d.userId), eq(vaultItems.kind, 'info'))).limit(1) : [];
  if (!item) return failed('저장된 개인 정보 목록에 없는 항목이다.');
  const name = item.label ?? '개인 정보';
  const [task] = await d.db.select({ title: tasks.title }).from(tasks).where(eq(tasks.id, d.taskId)).limit(1);
  const open = () => openAnywhere(d, { userId: d.userId, itemId, kind: 'info', origin: 'shell', context: contextText(task?.title ?? '', `「${[...name].slice(0, 40).join('')}」 읽음`) });
  let opened = await open();
  if ('failed' in opened && ['unreachable', 'not_booted', 'closing', 'log_store_unavailable', 'capacity_unavailable'].includes(opened.failed)) {
    await new Promise((resolve) => setTimeout(resolve, d.retryMs ?? VAULT_RETRY_MS));
    opened = await open();
  }
  if ('failed' in opened) {
    if (opened.failed === 'key') return failed(OLD_KEY_TEXT);
    if (opened.failed === 'signature') return failed(BAD_SIGNATURE_TEXT);
    if (opened.failed === 'gone') return failed('저장된 개인 정보 목록에 없는 항목이다.');
    const e = new VaultError(opened.failed);
    return failed(e.retryable ? '보안 서버를 쓸 수 없어 읽지 못했다. 여기서 멈추고 사용자에게 말한다.' : errorText(e));
  }
  return { ok: true, label: `「${name}」 읽음`, text: opened.value };
}

const WALLET_NOT_CARD_TEXT = '간편결제를 고른 결제라 저장한 카드를 넣지 않았다. 다른 수단으로 결제하려면 ask_permission 으로 다시 허락을 받는다.';

export async function vaultFill(d: VaultFillDeps, input: VaultFillInput): Promise<VaultFillOutcome> {
  const failed = (noun: string, text: string): ToolOutcome => ({ ok: false, label: `${noun} 넣지 못했어요`, text });
  const [keys] = await d.db.select().from(vaultKeys).where(eq(vaultKeys.userId, d.userId)).limit(1);
  const target = await targetOf(d, input, keys?.signPk, keys?.keyId);
  if (typeof target === 'string') return failed(NOUN[input.field], target);

  try {
    const held = await d.computer.hold({ refs: input.refs, field: input.field, sites: target.sites, allowPlain: target.allowPlain });
    try {
      if (target.card) {
        if (await pickedWallet(d.db, d.taskId)) return failed(target.noun, WALLET_NOT_CARD_TEXT);
        const { itemId, recordId, last4 } = target.card;
        const chain = held.cardChain!;
        if (await refusedPlace(d, 'card_site', chain)) return failed(target.noun, CARD_REJECTED_TEXT);
        const confirmed = await confirmedPlace(d, keys!.signPk, itemId, recordId, chain, cardSiteBindBytes);
        // 이미 받은 허락 안의 구매면 다시 묻지 않는다.
        const approval = input.purchase ? await purchaseApproval(d.db, d.taskId, d.changedAt) : null;
        const approved = approval !== null && covered(approval, [input.purchase!.title, ...input.purchase!.lines]);
        if (!confirmed) {
          // 꺼진 접근은 확인 카드보다 먼저 묻는다: 확인에 답한 뒤에야 접근 카드가 떴다(#316).
          if ((await accessState(d.db, d.vault, d.userId, new Date())) === 'off') return failed(target.noun, ACCESS_OFF_TEXT);
          const redacted = input.purchase && !approved ? { title: await d.computer.redact(input.purchase.title), lines: await Promise.all(input.purchase.lines.map((l) => d.computer.redact(l))) } : null;
          return { confirm: { form: 'card_site', site: held.site.host, itemId, recordId, chain, cardLast4: last4, purchase: redacted } };
        }
        if (input.purchase && !approved) return { ok: true, label: '구매 허락은 따로 여쭤야 해요', text: NEEDS_PERMISSION_TEXT };
      }
      if (target.anywhere) {
        const { itemId, recordId, label, confirmed } = target.anywhere;
        const { host, topHost } = held.site;
        const chain = topHost && topHost !== host ? [topHost, host] : [host];
        if (await refusedPlace(d, 'item_site', chain)) return failed(target.noun, SITE_REJECTED_TEXT);
        const signed = confirmed
          ? confirmed.some((p) => sameChain(p.chain, chain) && verifyVaultSignature(keys!.signPk, itemSiteBindBytes({ userId: d.userId, recordId, chain }), p.bind))
          : await confirmedPlace(d, keys!.signPk, itemId, recordId, chain, itemSiteBindBytes);
        if (!signed) {
          if ((await accessState(d.db, d.vault, d.userId, new Date())) === 'off') return failed(target.noun, ACCESS_OFF_TEXT);
          return { confirm: { form: 'item_site', site: host, itemId, recordId, chain, label } };
        }
      }
      const did = `${filledAt(held.site)}에 저장한 값을 넣음`;
      const context = d.context ? await d.computer.redact(d.context) : contextText(await d.computer.redact(d.title), did, target.oneTime?.code ? CODE_MARK : '');
      const release = () => d.vault.release({ userId: d.userId, source: target.source, field: target.field, origin: held.site.origin, context });
      const { value } = await release().catch(async (e) => {
        if (!(e instanceof VaultError) || !e.retryable) throw e;
        await new Promise((resolve) => setTimeout(resolve, d.retryMs ?? VAULT_RETRY_MS));
        return release();
      });
      await held.fill(value);
      if (target.oneTime) await discardOneTime(d.db, d.vault, { ids: [target.oneTime.id] });
      return { ok: true, label: `${held.site.host}에 ${target.noun} 넣었어요`, text: '넣었다' };
    } finally {
      await held.dispose();
    }
  } catch (e) {
    if (e instanceof BrowserToolError) return failed(target.noun, e.message);
    if (e instanceof VaultError) return failed(target.noun, errorText(e));
    throw e;
  }
}
