import { randomUUID } from 'node:crypto';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { appendEvent, cards, messages, type Db, type DbExecutor, notRewound } from '@pickle/db';
import { PERMISSION_CARD_REF, TAKEOVER_CARD_REF, TASK_CARD_REF, VAULT_CARD_REF, localizeDeep, localizeOp, type Locale, type PatchOp } from '@pickle/protocol';
import { publishEnvelope, type Envelope } from './bus.js';
import { userLocale } from './locale.js';
import { toWireMessage } from './messages.js';

/** 답을 받은 작업 카드의 현재 단계 글. */
export const ANSWERED_LABEL = '답을 받았어요';
/** 사용자가 그만둔 일을 카드·작업 상태·알림이 부르는 말. 할 수 없던 것은 「하지 못했어요」다. */
export const CANCELLED_TEXT = '취소됨';

/** 작업 카드 상태(`task-card` 번들이 읽는 값). */
export interface TaskCardState {
  title: string;
  status: 'queued' | 'provisioning' | 'running' | 'awaiting_permission' | 'succeeded' | 'failed';
  currentLabel: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  steps: Array<{ seq: number; tool: string; label: string }>;
  /** 사용자가 거절해 하지 않고 끝났다(`status` 는 `succeeded`). */
  declined?: boolean;
  /** `declined` 가운데 사용자가 거절·중단한 것이 아니라 피클이 하지 못하고 끝냈다. */
  unable?: boolean;
  /** `declined` 일 때 「그만뒀어요」 대신 보이는 말(내 PC 작업). */
  declinedText?: string;
  /** 완료 화면에서 읽은 주문·예약·신청 번호. */
  receipts?: string[];
  /** PC 에서 명령이 도는 동안 그 PC(「멈추기」를 보인다). */
  pc?: { name: string } | null;
  /** 모델이 선언한 큰 단계. `segments` 는 구간 길이(합 100), `done` 은 채운 구간 수. */
  plan?: TaskPlan;
}

export interface TaskPlan {
  segments: number[];
  done: number;
}

/** 허락 카드 상태(`permission-card` 번들이 읽는 값). */
export interface McpConsentView {
  account?: string;
  resource: string;
  scopes: Array<{ name: string; text?: string }>;
  /** scope 이름을 모를 때의 화면 권한 줄. */
  lines?: string[];
  /** 동의 화면 없이 돌아왔다. */
  returned?: true;
}

export interface PermissionCardState {
  requestId: string;
  emoji: string;
  title: string;
  /** 금액 줄은 `kind: 'amount'` 로 맨 뒤에 온다(#609). */
  rows: Array<{ label: string; value: string; kind?: 'amount' }>;
  /** `myAnswer`·`unconfirmedText` 는 눌렀지만 아직 반영되지 않은 동안 앱이 그린다. */
  options: Array<{ id: string; label: string; myAnswer?: string; unconfirmedText?: string }>;
  status: 'open' | 'answered';
  /** 로그인 방법을 고르는 카드다. 허락이 아니다. */
  choice?: true;
  /** MCP 권한 허락 카드(명세 23 §6). 새 앱은 `rows` 대신 이것을 그린다. */
  consent?: McpConsentView;
  /** 답한 뒤의 첫 줄·그 종류·덧줄·내 답(`AnswerView`). */
  resultText?: string;
  result?: 'answered' | 'no';
  resultNote?: string | null;
  myAnswer?: string | null;
  answerText: string | null;
  answeredBy: 'button' | 'chat' | null;
  /** 바꾸는 말·새 부탁이 대신해 닫혔다(승인이 아니다). */
  superseded?: boolean;
  /** 거절로 닫았다. */
  declined?: boolean;
  /** 채팅 말이 먼저 카드를 닫아 반영하지 못한 버튼의 글. */
  ignoredTap?: string;
}

/** 직접 조작 카드 상태(`takeover-card` 번들이 읽는 값). */
export interface TakeoverCardState {
  requestId: string;
  host: string;
  reason: string;
  status: 'open' | 'done' | 'closed' | 'expired';
  /** 넘겨받으면 비운다(「조작 중」). */
  holdUntil: string | null;
  doneText: string | null;
}

export interface CreatedCard {
  cardId: string;
  messageId: string;
  /** `card.created` 이벤트 번호. 카드 상태가 반영한 번호의 처음 값이다. */
  eventSeq: number;
}

/** 카드 말풍선(`message.created`, kind=card)·`card.created`·`cards` 행을 쓴다. 트랜잭션 안에서 부르고, 발행은 커밋 뒤. */
export async function insertCard(
  tx: DbExecutor,
  o: { userId: string; bundleRef: string; state: object; requestId?: string } & (
    | { taskId: string; peerErrandId?: never; actionId?: never; briefingRunId?: never }
    | { peerErrandId: string; taskId?: never; actionId?: never; briefingRunId?: never }
    | { actionId: string; taskId?: never; peerErrandId?: never; briefingRunId?: never }
    | { briefingRunId: string; taskId?: never; peerErrandId?: never; actionId?: never }
    /** 화면 카드(`screen-card`)만 주인이 없다. */
    | { taskId?: never; peerErrandId?: never; actionId?: never; briefingRunId?: never }
  ),
): Promise<{ card: CreatedCard; envs: Envelope[] }> {
  const cardId = randomUUID();
  // 저장하는 상태는 한국어 원문이다. 서버가 견주고 옮겨 담는 것은 원문이고, 나가는 것만 화면의 언어로 옮긴다.
  const locale = await userLocale(tx, o.userId);
  const [row] = await tx.insert(messages).values({ userId: o.userId, role: 'pickle', kind: 'card', body: { cardId, bundleRef: o.bundleRef } }).returning();
  const m = await appendEvent(tx, o.userId, 'message.created', (seq) => ({ message: toWireMessage({ ...row!, seq }) }));
  await tx.update(messages).set({ seq: m.seq }).where(eq(messages.id, row!.id));
  const c = await appendEvent(tx, o.userId, 'card.created', { cardId, messageId: row!.id, bundleRef: o.bundleRef, state: localizeDeep(locale, o.state, true) });
  await tx.insert(cards).values({ id: cardId, userId: o.userId, taskId: o.taskId ?? null, peerErrandId: o.peerErrandId ?? null, actionId: o.actionId ?? null, briefingRunId: o.briefingRunId ?? null, messageId: row!.id, bundleRef: o.bundleRef, state: o.state, eventSeq: c.seq, requestId: o.requestId ?? null });
  const env = (ev: typeof m): Envelope => ({ id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload });
  return { card: { cardId, messageId: row!.id, eventSeq: c.seq }, envs: [env(m), env(c)] };
}

/**
 * 작업 카드를 만든다. 같은 작업에는 작업 카드가 하나(`cards.task_id` 부분 유일) — 다시 부르면 있던 카드를 돌려준다.
 */
export async function createTaskCard(db: Db, redis: Redis, o: { userId: string; taskId: string; state: TaskCardState }): Promise<CreatedCard & { created: boolean }> {
  const out = await db.transaction(async (tx) => {
    const [existing] = await tx.select().from(cards).where(and(eq(cards.taskId, o.taskId), isNull(cards.requestId))).limit(1);
    if (existing) return { card: { cardId: existing.id, messageId: existing.messageId!, eventSeq: existing.eventSeq }, envs: [] as Envelope[], created: false };
    return { ...(await insertCard(tx, { ...o, bundleRef: TASK_CARD_REF })), created: true };
  });
  for (const env of out.envs) await publishEnvelope(redis, o.userId, env);
  return { ...out.card, created: out.created };
}

/** 허락 요청 하나의 카드를 트랜잭션 안에서 만든다. */
export async function createPermissionCardTx(tx: DbExecutor, o: { userId: string; taskId: string; requestId: string; state: PermissionCardState }): Promise<{ card: CreatedCard; envs: Envelope[] }> {
  return insertCard(tx, { ...o, bundleRef: PERMISSION_CARD_REF });
}

/** 입력 대기 하나의 카드. `state` 는 `@pickle/vault` 의 `VaultCardState`. */
export async function createVaultCardTx(tx: DbExecutor, o: { userId: string; taskId: string; requestId: string; state: object }): Promise<{ card: CreatedCard; envs: Envelope[] }> {
  return insertCard(tx, { ...o, bundleRef: VAULT_CARD_REF });
}

/** 직접 조작 하나의 카드. */
export async function createTakeoverCardTx(tx: DbExecutor, o: { userId: string; taskId: string; requestId: string; state: TakeoverCardState }): Promise<{ card: CreatedCard; envs: Envelope[] }> {
  return insertCard(tx, { ...o, bundleRef: TAKEOVER_CARD_REF });
}

/**
 * 카드 상태에 연산을 적용하고 `card.patch` 를 쓴다. 카드 행을 잠가 같은 카드의 패치를 직렬화하므로
 * 번호 순서와 상태에 반영된 순서가 같다. 스냅샷의 `eventSeq` 이하 패치는 앱이 버린다. 발행은 부르는 쪽이 커밋 뒤에 한다.
 */
export async function patchCardTx(tx: DbExecutor, o: { userId: string; cardId: string; ops: PatchOp[] }): Promise<{ seq: number; env: Envelope }> {
  return tx.transaction(async (t) => {
    const [c] = await t.select().from(cards).where(eq(cards.id, o.cardId)).for('update').limit(1);
    if (!c) throw new Error(`카드가 없다: ${o.cardId}`);
    const state = applyOps(c.state, o.ops);
    const locale = await userLocale(t, o.userId);
    const ev = await appendEvent(t, o.userId, 'card.patch', { cardId: o.cardId, ops: o.ops.map((op) => localizeOp(locale, op)) });
    await t.update(cards).set({ state, eventSeq: ev.seq }).where(eq(cards.id, o.cardId));
    return { seq: ev.seq, env: { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload } as Envelope };
  });
}

export async function patchCard(db: Db, redis: Redis, o: { userId: string; cardId: string; ops: PatchOp[] }): Promise<number> {
  const { env, seq } = await patchCardTx(db, o);
  await publishEnvelope(redis, o.userId, env);
  return seq;
}

export interface CardSnapshot {
  cardId: string;
  bundleRef: string;
  state: unknown;
  eventSeq: number;
}

/** 앱에 주는 카드: 저장한 원문을 지금 화면의 언어로 옮긴다. */
const shownCard = <T extends { state: unknown }>(locale: Locale, card: T): T => ({ ...card, state: localizeDeep(locale, card.state, true) });

/** 요청한 사용자의 카드만 돌려준다(남의 카드는 없는 것). */
export async function getCardSnapshot(db: Db, userId: string, cardId: string): Promise<(CardSnapshot & { taskId: string | null }) | null> {
  const [r] = await db
    .select({ cardId: cards.id, taskId: cards.taskId, bundleRef: cards.bundleRef, state: cards.state, eventSeq: cards.eventSeq })
    .from(cards)
    .where(and(eq(cards.id, cardId), eq(cards.userId, userId)))
    .limit(1);
  return r ? shownCard(await userLocale(db, userId), r) : null;
}

/** 카드 메시지 목록에 붙일 스냅샷(`cardId` → 스냅샷). */
export async function getCardSnapshots(db: Db, userId: string, cardIds: string[]): Promise<Map<string, CardSnapshot>> {
  const out = new Map<string, CardSnapshot>();
  for (const id of cardIds) {
    const s = await getCardSnapshot(db, userId, id);
    if (s) out.set(id, s);
  }
  return out;
}

/** 아직 답을 기다리는 카드(허락·입력). 앱이 불러온 대화 범위 밖의 것도 알 수 있게 오래된 것부터 모두 준다. */
export async function getOpenCards(db: Db, userId: string): Promise<CardSnapshot[]> {
  const rows = await db
    .select({ cardId: cards.id, bundleRef: cards.bundleRef, state: cards.state, eventSeq: cards.eventSeq })
    .from(cards)
    .innerJoin(messages, and(eq(messages.id, cards.messageId), notRewound))
    .where(and(eq(cards.userId, userId), sql`${cards.state}->>'status' = 'open'`))
    .orderBy(asc(messages.seq));
  const locale = await userLocale(db, userId);
  return rows.map((r) => shownCard(locale, r));
}

const unescape = (s: string): string => s.replace(/~1/g, '/').replace(/~0/g, '~');

/** RFC 6902 의 add·replace·remove 만(카드가 쓰는 만큼). 입력은 바꾸지 않는다. */
export function applyOps(state: unknown, ops: PatchOp[]): unknown {
  const root = structuredClone(state) as Record<string, unknown>;
  for (const op of ops) {
    const parts = op.path.split('/').slice(1).map(unescape);
    if (parts.length === 0) throw new Error('루트 경로는 바꿀 수 없다');
    let parent: unknown = root;
    for (const p of parts.slice(0, -1)) parent = (parent as Record<string, unknown>)[p];
    if (parent === null || typeof parent !== 'object') throw new Error(`경로가 없다: ${op.path}`);
    const key = parts.at(-1)!;
    if (Array.isArray(parent)) {
      const i = key === '-' ? parent.length : Number(key);
      if (!Number.isInteger(i) || i < 0 || i > parent.length) throw new Error(`배열 위치가 맞지 않다: ${op.path}`);
      if (op.op === 'add') parent.splice(i, 0, op.value);
      else if (op.op === 'replace') parent[i] = op.value;
      else if (op.op === 'remove') parent.splice(i, 1);
      else throw new Error(`지원하지 않는 연산: ${op.op}`);
    } else {
      const o = parent as Record<string, unknown>;
      if (op.op === 'add' || op.op === 'replace') o[key] = op.value;
      else if (op.op === 'remove') delete o[key];
      else throw new Error(`지원하지 않는 연산: ${op.op}`);
    }
  }
  return root;
}
