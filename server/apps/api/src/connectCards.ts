import { and, eq, sql } from 'drizzle-orm';
import { cards, pendingActions, type DbExecutor } from '@pickle/db';
import { patchCardTx, userLocale, type Envelope } from '@pickle/events';
import { localize, type ConnectTarget, type PatchOp } from '@pickle/protocol';
import type { AppContext } from './app.js';
import { sendUserMessage } from './userMessage.js';

/** 채팅에 띄운 휴대폰 쪽 연결 카드(캘린더·연락처·휴대폰 데이터)는 켜면 닫는다. `resume` 은 이어 갈 부탁의 카드다. */
export async function closeConnectCards(tx: DbExecutor, userId: string, provider: ConnectTarget, now?: number): Promise<{ envs: Envelope[]; resume: string | null }> {
  const open = await tx
    .select()
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'connect'), eq(pendingActions.state, 'open'), sql`${pendingActions.payload}->>'provider' = ${provider}`))
    .for('update');
  const envs: Envelope[] = [];
  let resume: string | null = null;
  for (const a of open) {
    const version = a.version + 1;
    const until = (a.payload as { resumeUntil?: string }).resumeUntil;
    if (until && now !== undefined && Date.parse(until) > now) resume = a.id;
    await tx.update(pendingActions).set({ state: 'done', version }).where(eq(pendingActions.id, a.id));
    const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, a.id)).limit(1);
    if (!card) continue;
    const ops: PatchOp[] = [
      { op: 'replace', path: '/status', value: 'done' },
      { op: 'replace', path: '/statusText', value: '연결했어요' },
      { op: 'replace', path: '/version', value: version },
    ];
    envs.push((await patchCardTx(tx, { userId, cardId: card.id, ops })).env);
  }
  return { envs, resume };
}

export const RESUME_TEXT = '접근을 허용했어요. 하던 부탁을 이어서 해 주세요.';

/** 카드를 보고 허용했으면 사용자의 말로 남기고 대화 차례를 만들어 하던 부탁을 이어 간다. */
export async function resumeAsked(ctx: AppContext, userId: string, actionId: string): Promise<void> {
  const sent = await sendUserMessage(ctx, userId, { text: localize(await userLocale(ctx.db, userId), RESUME_TEXT) }, `access:${actionId}`, [], undefined, false);
  if (sent.ok) await sent.enqueue();
}
