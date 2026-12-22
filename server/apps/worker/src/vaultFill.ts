/** `vault_fill`(셋째 조각 명세 §5·§7): 항목의 키·서명·사이트·칸을 확인한 뒤에만 `release` 하고 칸에 넣는다. */
import { and, eq } from 'drizzle-orm';
import type { VaultFillInput } from '@pickle/agent';
import { BrowserToolError, type ToolOutcome, type VaultComputer } from '@pickle/computer';
import { vaultItems, vaultKeys, type Db } from '@pickle/db';
import { itemBindBytes, VaultError, verifyVaultSignature, type SecretVault, type VaultRecord } from '@pickle/vault';

/** 「2초 뒤 한 번 더」. 시험에서 당긴다. */
export const VAULT_RETRY_MS = 2_000;

export const NOT_LISTED_TEXT = '저장된 비밀 목록에 없는 항목이다. 목록의 값을 쓰거나 request_login 을 부른다.';
export const NOT_LOGIN_TEXT = 'password 칸에는 로그인 항목만 넣을 수 있다.';
export const OLD_KEY_TEXT = '옛 키로 저장한 항목이라 쓸 수 없다. 사용자에게 지우고 다시 저장해 달라고 하거나 request_login 을 부른다.';
export const BAD_SIGNATURE_TEXT = '저장한 항목의 서명이 맞지 않아 넣지 않았다. 사용자에게 지우고 다시 저장해 달라고 하거나 request_login 을 부른다.';

const errorText = (e: VaultError): string => {
  if (e.retryable) return '보안 서버를 쓸 수 없어 넣지 않았다. 여기서 멈추고 사용자에게 말한다.';
  switch (e.code) {
    case 'delegation_absent':
      return '접근이 꺼져 있다. request_access 를 부른다.';
    case 'record_invalid':
    case 'key_mismatch':
      return OLD_KEY_TEXT;
    case 'one_time_absent':
      return '맡긴 값이 지워졌다. 다시 받는다.';
    default:
      return '지금은 이 값을 쓸 수 없다. 넣지 않았다. 여기서 멈추고 사용자에게 말한다.';
  }
};

/** 접근 기록에 「서버가 적은 말」로 남는 길이. */
const CONTEXT_LIMIT = 256;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FAILED_LABEL = '비밀번호를 넣지 못했어요';

export interface VaultFillDeps {
  db: Db;
  vault: SecretVault;
  computer: VaultComputer;
  /** 작업 행의 값. 항목도 `release` 도 이 사용자의 것만 본다. */
  userId: string;
  title: string;
  retryMs?: number;
}

export async function vaultFill(d: VaultFillDeps, input: VaultFillInput): Promise<ToolOutcome> {
  const fail = (text: string): ToolOutcome => ({ ok: false, label: FAILED_LABEL, text });
  const [item] = UUID.test(input.item) ? await d.db.select().from(vaultItems).where(and(eq(vaultItems.id, input.item), eq(vaultItems.userId, d.userId))).limit(1) : [];
  if (!item) return fail(NOT_LISTED_TEXT);
  if (item.kind !== 'login' || !item.site) return fail(NOT_LOGIN_TEXT);
  const [keys] = await d.db.select().from(vaultKeys).where(eq(vaultKeys.userId, d.userId)).limit(1);
  if (!keys || item.keyId !== keys.keyId) return fail(OLD_KEY_TEXT);
  const record = item.record as VaultRecord;
  const totp = item.totpRecord as VaultRecord | null;
  const bound = itemBindBytes({ userId: d.userId, recordIds: [record.id, ...(totp ? [totp.id] : [])], sites: [item.site], allowPlain: item.allowPlain });
  if (!item.bind || !verifyVaultSignature(keys.signPk, bound, item.bind)) return fail(BAD_SIGNATURE_TEXT);

  try {
    const held = await d.computer.hold({ refs: input.refs, field: input.field, sites: [item.site], allowPlain: item.allowPlain });
    try {
      const context = [...`${await d.computer.redact(d.title)} · ${held.site.topHost}`].slice(0, CONTEXT_LIMIT).join('');
      const release = () => d.vault.release({ userId: d.userId, source: { record }, field: 'value', origin: held.site.origin, context });
      const { value } = await release().catch(async (e) => {
        if (!(e instanceof VaultError) || !e.retryable) throw e;
        await new Promise((resolve) => setTimeout(resolve, d.retryMs ?? VAULT_RETRY_MS));
        return release();
      });
      await held.fill(value);
      return { ok: true, label: `${held.site.host}에 비밀번호를 넣었어요`, text: '넣었다' };
    } finally {
      await held.dispose();
    }
  } catch (e) {
    if (e instanceof BrowserToolError) return fail(e.message);
    if (e instanceof VaultError) return fail(errorText(e));
    throw e;
  }
}
