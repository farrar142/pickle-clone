import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { cards, events, permissionRequests, type DbExecutor } from '@pickle/db';
import { maskScreenCard, maskScreenInput, type ScreenCard } from '@pickle/pc-protocol';
import { permissionChannel, publishEnvelope, type Envelope } from './bus.js';
import { patchCardTx, ANSWERED_LABEL, CANCELLED_TEXT } from './cards.js';
import { closeTakeoverTx } from './takeover.js';
import { LIVE_KILL_CHANNEL, answerView } from '@pickle/protocol';
import { applyVaultAnswerTx } from './vaultAnswer.js';


/** 요청 행의 선택지 가운데 `optionId` 가 「하지 않는 쪽」인가. */
export const declinesOption = (options: unknown, optionId: string | null): boolean =>
  (options as Array<{ id: string; declines?: boolean }>).some((o) => o.id === optionId && o.declines === true);

export interface PermissionAnswer {
  userId: string;
  requestId: string;
  taskId: string;
  /** 채팅 답이 어느 선택지와도 뜻이 같지 않으면 null. */
  optionId: string | null;
  answerText: string;
  /** `app` 은 PC 가 다시 켜진 것, `expired` 는 하루가 지난 것(명세 08 §12). */
  answeredBy: 'button' | 'chat' | 'app' | 'expired';
  /** 내용을 바꾸거나 대신하는 말로 닫았다: 카드가 승인처럼 보이지 않는다. */
  superseded?: boolean;
  /** 거절로 닫았다: 카드가 승인과 다르게 보인다. */
  declined?: boolean;
  /** 비밀번호를 모른다는 말로 로그인 카드를 닫았다: 「비밀번호를 모르겠어요」 단추와 같다(#324). */
  passwordUnknown?: boolean;
  /** 아이디를 모른다는 말로 닫았다. */
  usernameUnknown?: boolean;
  /** `answerText` 가 사용자의 말이 아니라 서버가 닫으며 적은 글이다. */
  system?: boolean;
  at: Date;
}

/**
 * 허락 답을 확정하는 쓰기(버튼·채팅 공통): 요청 → `answered`, 허락 카드 닫기, 작업 카드 문구.
 * 요청 행을 잠그고 `open` 인 것을 확인한 트랜잭션에서 부른다. `write` 는 카드를 잠근 뒤(카드 → 사용자 순서)에 사용자의 말을 남기는 자리다.
 */
export async function applyPermissionAnswerTx(tx: DbExecutor, a: PermissionAnswer, write: () => Promise<Envelope | null>): Promise<Envelope[]> {
  const [request] = await tx.select({ kind: permissionRequests.kind, title: permissionRequests.title, options: permissionRequests.options, pc: permissionRequests.pc }).from(permissionRequests).where(eq(permissionRequests.id, a.requestId));
  // 입력 대기는 채팅 말로만 여기에 온다: 카드를 닫기만 한다(셋째 조각 명세 §8).
  if (request?.kind === 'vault') {
    const { userId, requestId, taskId, optionId, answerText, at } = a;
    return applyVaultAnswerTx(tx, { userId, requestId, taskId, optionId, answerText, at, answeredBy: 'chat', status: 'closed', doneText: null, result: a.passwordUnknown || a.usernameUnknown ? 'forgot' : a.declined ? 'dismissed' : null, ...(a.usernameUnknown ? { what: 'username' as const } : {}) }, write);
  }
  // 직접 조작은 답이 아니다(넷째 조각 명세 §6·§8): 그만두거나 바꾸는 말만 요청을 `cancelled` 로 닫는다.
  if (request?.kind === 'takeover') {
    if (!a.superseded && !a.declined) throw new Error('직접 조작 요청은 채팅 답·허락 버튼으로 확정하지 않는다');
    const closed = await closeTakeoverTx(tx, { userId: a.userId, requestId: a.requestId, result: 'cancelled', answeredBy: 'chat' });
    const written = await write();
    return [...(written ? [written] : []), ...(closed?.envs ?? [])];
  }
  await tx
    .update(permissionRequests)
    .set({ status: 'answered', optionId: a.optionId, answerText: a.answerText, answeredBy: a.answeredBy, answeredAt: a.at })
    .where(eq(permissionRequests.id, a.requestId));
  const [permissionCard] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.requestId, a.requestId)).for('update');
  const [taskCard] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.taskId, a.taskId), isNull(cards.requestId))).for('update');
  const written = await write();
  const envs: Envelope[] = written ? [written] : [];
  const view = answerView({ ...a, answeredBy: a.answeredBy === 'chat' ? 'chat' : 'button', title: request!.title, options: request!.options as Array<{ id: string; label: string; declines?: boolean }> });
  const answered = await patchCardTx(tx, {
    userId: a.userId,
    cardId: permissionCard!.id,
    ops: [
      { op: 'replace', path: '/status', value: 'answered' },
      { op: 'replace', path: '/answerText', value: a.answerText },
      { op: 'replace', path: '/answeredBy', value: a.answeredBy },
      ...(a.superseded ? [{ op: 'add' as const, path: '/superseded', value: true }] : []),
      ...(a.declined ? [{ op: 'add' as const, path: '/declined', value: true }] : []),
      ...Object.entries(view).map(([key, value]) => ({ op: 'add' as const, path: `/${key}`, value })),
    ],
  });
  envs.push(answered.env);
  const shown = request!.pc?.type === 'approve' ? request!.pc : null;
  if (shown?.request.screen) envs.push(...(await maskScreenRequestTx(tx, { userId: a.userId, requestId: a.requestId, cardId: permissionCard!.id })));
  if (taskCard) envs.push((await patchCardTx(tx, { userId: a.userId, cardId: taskCard.id, ops: [{ op: 'replace', path: '/currentLabel', value: a.declined ? CANCELLED_TEXT : ANSWERED_LABEL }] })).env);
  return envs;
}

/**
 * 화면 카드의 창 글은 답을 기다리는 동안만 둔다(명세 10 §9). 답·만료·그만두기가 모두 여기를 지난다.
 * 요청, 카드 상태, 카드를 만든 이벤트의 복사본을 가린 값으로 바꾼다.
 */
async function maskScreenRequestTx(tx: DbExecutor, o: { userId: string; requestId: string; cardId: string }): Promise<Envelope[]> {
  const [row] = await tx.select({ pc: permissionRequests.pc }).from(permissionRequests).where(eq(permissionRequests.id, o.requestId));
  const data = row!.pc!;
  if (data.type !== 'approve' || !data.request.screen) return [];
  const screen = maskScreenCard(data.request.screen as ScreenCard);
  const input = maskScreenInput(data.request.tool, data.request.input as Record<string, unknown>);
  await tx.update(permissionRequests).set({ pc: { ...data, request: { ...data.request, screen, input } } }).where(eq(permissionRequests.id, o.requestId));
  const patched = await patchCardTx(tx, { userId: o.userId, cardId: o.cardId, ops: [{ op: 'replace', path: '/pc/screen', value: screen }, { op: 'replace', path: '/pc/input', value: input }] });
  await tx
    .update(events)
    .set({ payload: sql`jsonb_set(jsonb_set(${events.payload}, '{state,pc,screen}', ${JSON.stringify(screen)}::jsonb), '{state,pc,input}', ${JSON.stringify(input)}::jsonb)` })
    .where(and(eq(events.userId, o.userId), eq(events.type, 'card.created'), sql`${events.payload}->>'cardId' = ${o.cardId}`));
  return [patched.env];
}

/** 커밋 뒤: 이벤트를 발행하고 답을 기다리는 job 을 깨운다. */
export async function announcePermissionAnswer(redis: Redis, o: { userId: string; taskId: string; requestId: string; envs: Envelope[] }): Promise<void> {
  for (const env of o.envs) await publishEnvelope(redis, o.userId, env);
  await redis.publish(permissionChannel(o.taskId), o.requestId);
  // 직접 조작을 말로 닫았으면 live 의 세션이 끊겨야 한다. 다른 종류의 id 는 live 가 모른다.
  await redis.publish(LIVE_KILL_CHANNEL, o.requestId);
}
