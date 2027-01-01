/** 사이트 없이 맡긴 것(스위치를 끈 비밀 정보와 한 번 값): 통화 키패드처럼 웹 입력 밖에서도 쓴다(명세 21 §9). */
import { and, asc, eq, gt, inArray, isNull, lte, notInArray, or, sql } from 'drizzle-orm';
import { permissionRequests, tasks, vaultItems, vaultKeys, vaultOneTime, type Db } from '@pickle/db';
import { itemBindBytes, VaultError, verifyVaultSignature, type ReleaseSource, type SecretVault, type VaultRecord } from '@pickle/vault';

/** 접근 기록에서 인증번호를 맡기고 지운 줄의 머리. */
export const CODE_MARK = '[인증번호] ';

export interface AnywhereItem {
  id: string;
  label: string;
}

export async function anywhereItems(db: Db, userId: string, now: Date): Promise<AnywhereItem[]> {
  const [held, stored] = await Promise.all([
    db
      .select({ id: vaultOneTime.id, label: vaultOneTime.label })
      .from(vaultOneTime)
      .where(and(eq(vaultOneTime.userId, userId), isNull(vaultOneTime.taskId), isNull(vaultOneTime.site), gt(vaultOneTime.expiresAt, now)))
      .orderBy(asc(vaultOneTime.expiresAt), asc(vaultOneTime.id)),
    db
      .select({ id: vaultItems.id, label: vaultItems.label, sites: vaultItems.sites })
      .from(vaultItems)
      .where(and(eq(vaultItems.userId, userId), eq(vaultItems.kind, 'secret')))
      .orderBy(asc(vaultItems.createdAt), asc(vaultItems.id)),
  ]);
  return [...held, ...stored.filter((s) => !s.sites?.length).map((s) => ({ id: s.id, label: s.label ?? '비밀 정보' }))];
}

/** 모델이 적은 것(식별자나 이름)을 항목으로. 이름이 둘 이상에 맞으면 고르지 않는다. */
export function pickAnywhere(items: readonly AnywhereItem[], refs: readonly string[]): { items: AnywhereItem[] } | { missing: string } {
  const picked = new Map<string, AnywhereItem>();
  for (const ref of refs) {
    const named = items.filter((i) => i.label === ref);
    const item = items.find((i) => i.id === ref) ?? (named.length === 1 ? named[0] : undefined);
    if (!item) return { missing: ref };
    picked.set(item.id, { id: item.id, label: item.label });
  }
  return { items: [...picked.values()] };
}

export type OpenFailure = 'gone' | 'key' | 'signature' | VaultError['code'];

/**
 * 값을 연다. [origin] 은 값이 들어가는 곳(`tel:+…` 또는 `shell`)이고 접근 기록에 남는다.
 * 돌려주는 값은 평문이라 메모리에만 둔다. 한 번 값은 [used] 로 지운다.
 */
export async function openAnywhere(
  deps: { db: Db; vault: SecretVault; now: Date },
  o: { userId: string; itemId: string; origin: string; context: string; kind?: 'info' },
): Promise<{ value: string; used: () => Promise<void> } | { failed: OpenFailure }> {
  const { db, vault } = deps;
  const [keys] = await db.select().from(vaultKeys).where(eq(vaultKeys.userId, o.userId)).limit(1);
  let source: ReleaseSource;
  let used = async () => {};
  const [held] = o.kind ? [] : await db
    .select()
    .from(vaultOneTime)
    .where(and(eq(vaultOneTime.id, o.itemId), eq(vaultOneTime.userId, o.userId), isNull(vaultOneTime.taskId), isNull(vaultOneTime.site), gt(vaultOneTime.expiresAt, deps.now)))
    .limit(1);
  if (held) {
    if (held.keyId !== keys?.keyId) return { failed: 'key' };
    source = { oneTime: { keyId: held.keyId, id: held.id } };
    used = () => discardOneTime(db, vault, { ids: [held.id] });
  } else {
    // 식별자 꼴이 아니면 비밀 정보 표를 묻지 않는다.
    const [item] = /^[0-9a-f-]{36}$/i.test(o.itemId) ? await db.select().from(vaultItems).where(and(eq(vaultItems.id, o.itemId), eq(vaultItems.userId, o.userId), eq(vaultItems.kind, o.kind ?? 'secret'))).limit(1) : [];
    if (!item || item.sites?.length) return { failed: 'gone' };
    if (!keys || item.keyId !== keys.keyId) return { failed: 'key' };
    const record = item.record as VaultRecord;
    if (!item.bind || !verifyVaultSignature(keys.signPk, itemBindBytes({ userId: o.userId, recordIds: [record.id], sites: [], allowPlain: item.allowPlain }), item.bind)) return { failed: 'signature' };
    source = { record };
  }
  try {
    const { value } = await vault.release({ userId: o.userId, source, field: 'value', origin: o.origin, context: o.context });
    return { value, used };
  } catch (e) {
    if (e instanceof VaultError) return { failed: e.code };
    throw e;
  }
}

/** 작업이 끝난 상태 밖의 것: 맡긴 값을 아직 쓸 수 있다. */
const OPEN_STATUSES: Array<typeof tasks.$inferSelect.status> = ['queued', 'provisioning', 'running', 'awaiting_permission'];

/**
 * 맡긴 값·인증번호를 지운다(명세 §7): 쓴 직후(`ids`), 작업 끝(`taskId`), 남은 것 거두기(둘 다 없음, 끝난 작업의 것과 하루가 지난 것).
 * 지우지 못한 것은 행을 남겨 다음에 다시 한다. 그래도 남으면 노드가 시간이 지나 지운다.
 */
export async function discardOneTime(db: Db, vault: SecretVault, o: { ids?: string[]; taskId?: string } = {}): Promise<void> {
  const rows = o.ids
    ? await db.select().from(vaultOneTime).where(inArray(vaultOneTime.id, o.ids))
    : await db
        .select({ id: vaultOneTime.id, userId: vaultOneTime.userId, keyId: vaultOneTime.keyId })
        .from(vaultOneTime)
        .leftJoin(tasks, eq(tasks.id, vaultOneTime.taskId))
        .where(o.taskId ? and(eq(tasks.id, o.taskId), notInArray(tasks.status, OPEN_STATUSES)) : or(notInArray(tasks.status, OPEN_STATUSES), lte(vaultOneTime.expiresAt, new Date())));
  for (const r of rows) {
    try {
      const [code] = await db.select({ id: permissionRequests.id }).from(permissionRequests).where(and(eq(permissionRequests.userId, r.userId), sql`${permissionRequests.vault}->>'form' = 'code'`, sql`${permissionRequests.vault}->>'itemId' = ${r.id}`)).limit(1);
      await vault.discard({ userId: r.userId, keyId: r.keyId, ids: [r.id], context: `${code ? CODE_MARK : ''}맡긴 값을 쓴 뒤 지움` });
      await db.delete(vaultOneTime).where(eq(vaultOneTime.id, r.id));
    } catch (e) {
      console.error('[vault] 맡긴 값 지우기 실패', { userId: r.userId, code: e instanceof VaultError ? e.code : 'error' });
    }
  }
}
