// 먼저 말하기의 제안: 적기(확인 커서와 한 트랜잭션), 채팅에 올리기와 폰 알림, 닫기(명세 22 §4·§9·§10).
import { createHash } from 'node:crypto';
import { and, eq, gte, lt, lte, ne, sql } from 'drizzle-orm';
import { logFailure } from '@pickle/agent';
import { CARD } from '@pickle/core/connect/reconnect.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { offerConnectCard } from '@pickle/core/connect/reconnect.js';
import { automationUsage, pendingActions, suggestionSeen, users, type DbExecutor } from '@pickle/db';
import { isSuspended, postMessage } from '@pickle/events';
import { DEFAULT_TIME_ZONE, instantOf, wallTime } from '@pickle/protocol';
import { alreadyThere, propose } from '../connect/addEvent.js';
import { outsideLine } from '@pickle/core/connect/mask.js';
import type { ProposedEvent } from '../connect/calendarCard.js';
import { calendarConnection } from '../connect/calendarRun.js';
import type { Found } from './judge.js';
import { DAILY_SUGGESTIONS, SUGGESTION_TTL_MS } from './policy.js';

export const EVENT_TEXT = '메일에 약속이 있어요. 캘린더에 넣을까요?';
export const CONNECT_EVENT_TEXT = '메일에 약속이 있어요. 캘린더를 연결하면 넣어 드려요';
export const PUSH_TITLE = '확인해 볼 것이 있어요';
export const pushTitleOf = (n: number) => (n > 1 ? `확인해 볼 것 ${n}건` : PUSH_TITLE);
/** 일하는 모델의 이력에 남는 한 줄. */
export const RECORD = '[기록] 제안함';

const DAY = 86_400_000;
const PAYLOAD_KEEP_MS = 30 * DAY;
const SEEN_KEEP_MS = 90 * DAY;

export interface SuggestionPayload {
  type?: 'event';
  connectionId?: string;
  mailId?: string;
  thread?: string;
  sender?: string;
  event?: ProposedEvent;
  /** 채팅에 올렸거나 올리는 중이다. */
  posted?: true;
}

const hash = (value: string) => createHash('sha256').update(value).digest('base64url');
const addressOf = (from: string) => (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();

/** 같은 대상: 같은 메일 대화, 또는 같은 사람이 보낸 같은 때의 약속. 모델이 쓴 이름은 부를 때마다 달라 보지 않는다. */
const targetsOf = (connectionId: string, f: Found) => [hash(`mail:${connectionId}:${f.mail.thread}`), hash(`event:${addressOf(f.mail.from)}:${f.event.start}`)];

/** 같은 대상과 하루 상한을 거르고 적는다. 상한을 넘은 것은 적지 않는다. */
export async function saveSuggestions(tx: DbExecutor, o: { userId: string; connectionId: string; found: readonly Found[]; timeZone: string; now: Date }): Promise<void> {
  if (o.found.length === 0) return;
  // 한 사용자의 연결 여럿이 함께 돌아도 상한을 넘지 않게 사용자 행을 잠근다.
  await tx.select({ id: users.id }).from(users).where(eq(users.id, o.userId)).for('update');
  const today = instantOf(new Date(`${wallTime(o.now, o.timeZone).toISOString().slice(0, 10)}T00:00:00Z`), o.timeZone);
  const [said] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, o.userId), eq(pendingActions.kind, 'suggestion'), gte(pendingActions.createdAt, today)));
  let left = DAILY_SUGGESTIONS - said!.n;
  for (const f of o.found) {
    if (left <= 0) return;
    const targets = targetsOf(o.connectionId, f);
    const [seen] = await tx
      .select({ hash: suggestionSeen.targetHash })
      .from(suggestionSeen)
      .where(and(eq(suggestionSeen.userId, o.userId), sql`${suggestionSeen.targetHash} IN ${targets}`))
      .limit(1);
    if (seen) continue;
    await tx.insert(suggestionSeen).values(targets.map((targetHash) => ({ userId: o.userId, targetHash, createdAt: o.now }))).onConflictDoNothing();
    const payload: SuggestionPayload = { type: 'event', connectionId: o.connectionId, mailId: f.mail.id, thread: f.mail.thread, sender: outsideLine(f.mail.from, 60), event: f.event };
    await tx.insert(pendingActions).values({ userId: o.userId, kind: 'suggestion', payload, createdAt: o.now, expiresAt: new Date(o.now.getTime() + SUGGESTION_TTL_MS) });
    left -= 1;
  }
}

/** 말풍선과 카드를 올린다. 이미 캘린더에 있는 약속이면 닫고 false. */
async function post(deps: FeatureDeps, userId: string, id: string, payload: SuggestionPayload): Promise<boolean> {
  const event = payload.event!;
  const [u] = await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
  const timeZone = u?.timezone ?? DEFAULT_TIME_ZONE;
  const calendar = await calendarConnection(deps, userId);
  if (calendar && (await alreadyThere(deps, userId, calendar, event, timeZone, null))) {
    await deps.db.update(pendingActions).set({ state: 'dismissed' }).where(eq(pendingActions.id, id));
    return false;
  }
  const { message } = await postMessage(deps.db, deps.redis, {
    userId,
    role: 'pickle',
    kind: 'text',
    body: { text: calendar ? EVENT_TEXT : CONNECT_EVENT_TEXT, external: true, record: RECORD },
    clientId: `suggestion:${id}`,
  });
  if (!calendar) await offerConnectCard(deps, { userId, messageId: message.id, provider: 'google', card: CARD.google });
  // 바로 하는 말(`direct`)이 없어 「허용」 설정이어도 카드다.
  else await propose(deps, { userId, event, timeZone, sender: payload.sender!, phone: false });
  return true;
}

/** 아직 올리지 않은 제안을 올리고 폰 알림은 하나만 보낸다. */
export async function postSuggestions(deps: FeatureDeps, userId: string, o: { createdBefore?: Date } = {}): Promise<void> {
  if (await isSuspended(deps.db, userId)) return;
  const open = and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'suggestion'), eq(pendingActions.state, 'open'), sql`NOT ${pendingActions.payload} ? 'posted'`);
  // 먼저 잡아 같은 것을 두 번 올리지 않는다.
  const claimed = await deps.db
    .update(pendingActions)
    .set({ payload: sql`${pendingActions.payload} || '{"posted": true}'::jsonb` })
    .where(and(open, o.createdBefore ? lte(pendingActions.createdAt, o.createdBefore) : undefined))
    .returning({ id: pendingActions.id, payload: pendingActions.payload, createdAt: pendingActions.createdAt });
  const posted: string[] = [];
  for (const { id, payload } of claimed.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    try {
      if (await post(deps, userId, id, payload as SuggestionPayload)) posted.push(id);
    } catch (e) {
      logFailure('suggestion_post_failed', { suggestionId: id }, e);
      await deps.db.update(pendingActions).set({ payload: sql`${pendingActions.payload} - 'posted'` }).where(eq(pendingActions.id, id));
    }
  }
  if (posted.length === 0) return;
  await deps.push.sendNotice?.(userId, { type: 'suggestion', title: pushTitleOf(posted.length), refs: posted.join(',') });
}

/** 때가 지난 제안을 닫고, 닫힌 지 30일 된 것의 내용과 90일 지난 대상 기록을 비운다. */
export async function retireSuggestions(deps: FeatureDeps): Promise<void> {
  const now = deps.now().getTime();
  const mine = eq(pendingActions.kind, 'suggestion');
  await deps.db.update(pendingActions).set({ state: 'expired' }).where(and(mine, eq(pendingActions.state, 'open'), lte(pendingActions.expiresAt, new Date(now))));
  await deps.db
    .update(pendingActions)
    .set({ payload: {} })
    .where(and(mine, ne(pendingActions.state, 'open'), lt(pendingActions.expiresAt, new Date(now - PAYLOAD_KEEP_MS)), sql`${pendingActions.payload} <> '{}'::jsonb`));
  await deps.db.delete(suggestionSeen).where(lt(suggestionSeen.createdAt, new Date(now - SEEN_KEEP_MS)));
  // 자동화를 끈 배포에서는 자동화의 정리가 돌지 않는다.
  await deps.db.delete(automationUsage).where(and(sql`${automationUsage.kind} IN ('suggest_mail', 'suggest_judge')`, lt(automationUsage.day, new Date(now - PAYLOAD_KEEP_MS).toISOString().slice(0, 10))));
}
