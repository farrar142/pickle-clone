import { and, eq, isNull, sql } from 'drizzle-orm';
import { cards, permissionRequests, type DbExecutor } from '@pickle/db';
import type { Envelope } from './bus.js';
import { patchCardTx, ANSWERED_LABEL } from './cards.js';

/** 다른 일에 비켜 닫은 카드는 답을 받은 것이 아니다. */
export const YIELDED_LABEL = '인증번호는 나중에 다시 여쭤볼게요';

export interface VaultAnswer {
  userId: string;
  requestId: string;
  taskId: string;
  /** `permission_requests.vault.result`. 바꾸는 말로 닫혀 거절이 아니면 null. */
  result: 'saved' | 'ready' | 'on' | 'confirmed' | 'forgot' | 'dismissed' | 'expired' | null;
  status: 'done' | 'closed' | 'expired';
  doneText: string | null;
  answerText: string;
  answeredBy: 'app' | 'chat';
  optionId?: string | null;
  /** `saved` 면 저장한 항목, `ready` 면 맡긴 값의 id. */
  itemId?: string;
  /** 답 없이 닫은 까닭(`permission_requests.vault.closedBy`). */
  closedBy?: 'yield' | 'timeout';
  /** `forgot` 가운데 아이디를 모른다. */
  what?: 'username';
  at: Date;
}

/** 입력 없이 닫은 카드의 결과 글(#324). */
const closedText = (form: string, result: VaultAnswer['result'], what?: 'username'): string =>
  result === 'forgot' && what === 'username' ? '아이디를 모른다고 했어요' : result === 'forgot' ? '비밀번호를 모른다고 했어요' : form === 'card_site' ? '넣지 않았어요' : form === 'access' ? '켜지 않았어요' : '입력하지 않았어요';

/**
 * 입력 대기의 답을 확정하는 쓰기(앱·채팅·만료 공통): 요청 → `answered`, 입력 카드 닫기, 작업 카드 문구.
 * 부르는 규칙은 `applyPermissionAnswerTx` 와 같고, 커밋 뒤에는 `announcePermissionAnswer` 를 부른다.
 */
export async function applyVaultAnswerTx(tx: DbExecutor, a: VaultAnswer, write: () => Promise<Envelope | null> = async () => null): Promise<Envelope[]> {
  const patch = { result: a.result, ...(a.itemId ? { itemId: a.itemId } : {}), ...(a.closedBy ? { closedBy: a.closedBy } : {}), ...(a.what ? { what: a.what } : {}) };
  const [request] = await tx
    .update(permissionRequests)
    .set({
      status: 'answered',
      optionId: a.optionId ?? null,
      answerText: a.answerText,
      answeredBy: a.answeredBy,
      answeredAt: a.at,
      vault: sql`${permissionRequests.vault} || ${JSON.stringify(patch)}::jsonb`,
    })
    .where(eq(permissionRequests.id, a.requestId))
    .returning({ vault: permissionRequests.vault });
  const doneText = a.status === 'closed' ? closedText((request!.vault as { form: string }).form, a.result, a.what) : a.doneText;
  const [vaultCard] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.requestId, a.requestId)).for('update');
  const [taskCard] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.taskId, a.taskId), isNull(cards.requestId))).for('update');
  const written = await write();
  const envs: Envelope[] = written ? [written] : [];
  const closed = await patchCardTx(tx, {
    userId: a.userId,
    cardId: vaultCard!.id,
    ops: [
      { op: 'replace', path: '/status', value: a.status },
      { op: 'replace', path: '/doneText', value: doneText },
    ],
  });
  envs.push(closed.env);
  if (taskCard) envs.push((await patchCardTx(tx, { userId: a.userId, cardId: taskCard.id, ops: [{ op: 'replace', path: '/currentLabel', value: a.closedBy === 'yield' ? YIELDED_LABEL : ANSWERED_LABEL }] })).env);
  return envs;
}
