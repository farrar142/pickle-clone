// 자동화를 만들고 「만든 말풍선」을 내는 곳. 대화의 도구와, 연결 카드로 연결을 마친 뒤(명세 11 §4)가 함께 쓴다.
import { isDeepStrictEqual } from 'node:util';
import { and, eq, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { connections, pendingActions, users } from '@pickle/db';
import { conditionText, createAutomation, listAutomations, postMessage, ScheduleError, triggerOf, type AutomationRecord, type NewAutomation } from '@pickle/events';
import type { PendingAutomation } from '../connect/reconnect.js';
import { automationCondition, CHECK_EVERY, checkEveryText, everyText, cycleRunsPerDay, isOAuthProvider, type AutomationTrigger, type ConnectProvider, type MailTopic } from '@pickle/protocol';
import { askedTopics } from '../connect/mask.js';
import type { FeatureDeps } from '../base/feature.js';
import { COMPUTER_RUNS_PER_DAY } from '../schedule/taskRun.js';
import { logFailure } from '@pickle/agent';
import { isSeatWatch, seatEveryMs } from './seats.js';

export type { PendingAutomation };
export const PENDING_KEEP_MS = 24 * 60 * 60_000;

export const timeZoneOf = async (deps: FeatureDeps, userId: string): Promise<string> =>
  (await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)))[0]!.timezone;

type Asked = Pick<NewAutomation, 'instruction' | 'trigger' | 'action'>;

const onWith = async (deps: FeatureDeps, userId: string, o: Asked): Promise<AutomationRecord[]> =>
  (await listAutomations(deps.db, userId)).filter((a) => a.state === 'on' && a.instruction === o.instruction && a.action === o.action);

export const sameAutomation = async (deps: FeatureDeps, userId: string, o: Asked): Promise<boolean> =>
  (await onWith(deps, userId, o)).some((a) => isDeepStrictEqual(triggerOf(a), o.trigger));

/** 결제·병원 주제만 빼면 같은, 앞서 켠 것들. */
export async function withoutTopics(deps: FeatureDeps, userId: string, o: Asked): Promise<AutomationRecord[]> {
  if (o.trigger.type !== 'mail' || !o.trigger.topics) return [];
  const rest = { ...o.trigger };
  delete rest.topics;
  return (await onWith(deps, userId, o)).filter((a) => isDeepStrictEqual(triggerOf(a), rest));
}

const TOPIC_NAMES: Record<MailTopic, string> = { money: '결제·금융', health: '병원' };

/** 결제·병원 메일을 어떻게 다루는지. 알림이 아니면 그 메일에는 하지 않는다. */
function privateText({ trigger, action }: NewAutomation): string[] {
  if (trigger.type !== 'mail') return [];
  if (trigger.topics) return [`${trigger.topics.map((t) => TOPIC_NAMES[t]).join('·')} 메일은 보낸이와 제목으로 가려요`];
  const asked = action === 'notify' ? [] : askedTopics([...trigger.from, ...(trigger.about ? [trigger.about] : [])]);
  return asked.length > 0 ? [`${asked.map((t) => TOPIC_NAMES[t]).join('·')} 메일에는 알림만 돼요`] : [];
}

/** 「5분마다 확인」. 말한 간격이 실제와 다르면 그 간격은 못 정한다고 함께 말한다. */
function everyPart(trigger: AutomationTrigger, saidMs: number | undefined): string[] {
  const { type } = trigger;
  const seats = isSeatWatch(trigger);
  const every = seats ? `${everyText(seatEveryMs('fetch'))}마다 확인` : checkEveryText(type);
  if (!every) return [];
  const actual = seats ? seatEveryMs('fetch') : type === 'web' ? CHECK_EVERY.fetch : CHECK_EVERY[type as 'mail' | 'calendar'];
  if (!saidMs || saidMs === actual) return [every];
  const said = saidMs % 3_600_000 === 0 ? `${saidMs / 3_600_000}시간` : `${saidMs / 60_000}분`;
  return [`${said}마다는 못 정해서 ${every}해요`];
}

/** 메일·일정 확인(look_up)만으로 끝나는 할 일. 컴퓨터를 쓰지 않는다. */
async function lookUpOnly(deps: FeatureDeps, userId: string, instruction: string): Promise<boolean> {
  const mail = /메일/.test(instruction);
  const calendar = /일정|캘린더/.test(instruction);
  if ((!mail && !calendar) || /https?:|사이트|페이지|검색|뉴스|가격|재고|주문|예약|구매|결제해/.test(instruction)) return false;
  const rows = await deps.db.select({ mailOn: connections.mailOn, calendarOn: connections.calendarOn }).from(connections).where(and(eq(connections.userId, userId), ne(connections.status, 'disconnecting')));
  return (!mail || rows.some((r) => r.mailOn)) && (!calendar || rows.some((r) => r.calendarOn));
}

/** 하루에 도는 횟수가 컴퓨터 한도보다 많으면 처음부터 말한다. */
async function computerPart(deps: FeatureDeps, input: NewAutomation): Promise<string[]> {
  if (input.action !== 'task' || cycleRunsPerDay(input.trigger) <= COMPUTER_RUNS_PER_DAY || (await lookUpOnly(deps, input.userId, input.instruction))) return [];
  return [`컴퓨터를 쓰게 되면 예약한 작업과 합쳐 하루 ${COMPUTER_RUNS_PER_DAY}번까지이고, 그 뒤에는 컴퓨터 없이 마무리해요`];
}

export async function createAndAnnounce(deps: FeatureDeps, input: NewAutomation & { saidEveryMs?: number }): Promise<AutomationRecord> {
  const made = await createAutomation(deps.db, deps.redis, input, deps.now());
  // 목록과 같은 이름으로 부른다. 이름과 조건이 같은 말이면 한 번만 적는다.
  const full = conditionText(made, await timeZoneOf(deps, input.userId), deps.now());
  const bare = automationCondition(triggerOf(made));
  const rest = full.slice(bare.length + ' · '.length);
  const named = made.title.startsWith(bare) ? [made.title, ...(rest ? [rest] : [])] : bare.startsWith(made.title) ? [full] : [made.title, full];
  // 메일·일정·페이지가 바뀌면 할 일은 이름에 없다.
  const work = input.action === 'task' && input.trigger.type !== 'cycle' ? [`할 일: 「${made.instruction}」`] : input.action === 'event_card' ? ['일정 카드로 물어봐요'] : [];
  const once = input.options.repeat === 'once' ? [input.action === 'task' ? '한 번 하면 끝나요' : '한 번 알리면 끝나요'] : [];
  const parts = [...named, ...work, ...privateText(input), ...once, ...everyPart(input.trigger, input.saidEveryMs), ...(await computerPart(deps, input)), ...(input.trigger.type === 'web' ? ['지금 한 번 확인할게요'] : [])];
  await postMessage(deps.db, deps.redis, {
    userId: input.userId,
    role: 'pickle',
    kind: 'text',
    body: { text: `자동화를 켰어요: ${parts.join(' · ')}`, automationId: made.id, automationCard: 'made' },
    clientId: `automation:${made.id}`,
  });
  return made;
}

const pendingOf = sql`${pendingActions.payload} ? 'automation'`;
const without = sql`${pendingActions.payload} - 'automation' - 'more'`;

/** [provider] 의 열린 연결 카드에 맡긴 부탁을 꺼낸다. 꺼낸 것은 카드에서 지워 한 번만 만든다. */
export async function takePending(deps: FeatureDeps, userId: string, provider: ConnectProvider): Promise<PendingAutomation[]> {
  return deps.db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: pendingActions.id, payload: pendingActions.payload })
      .from(pendingActions)
      .where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'connect'), eq(pendingActions.state, 'open'), sql`${pendingActions.payload}->>'provider' = ${provider}`, pendingOf))
      .orderBy(pendingActions.createdAt)
      .for('update');
    if (rows.length === 0) return [];
    await tx.update(pendingActions).set({ payload: without }).where(inArray(pendingActions.id, rows.map((r) => r.id)));
    return rows
      .flatMap((r) => {
        const { automation, more = [] } = r.payload as { automation: PendingAutomation; more?: PendingAutomation[] };
        return [...more, automation];
      })
      .filter((p) => Date.parse(p.until) > deps.now().getTime());
  });
}

/** 닫았거나 하루가 지난 카드의 부탁을 버린다. */
export async function dropStalePending(deps: FeatureDeps): Promise<void> {
  await deps.db
    .update(pendingActions)
    .set({ payload: without })
    .where(and(eq(pendingActions.kind, 'connect'), pendingOf, or(ne(pendingActions.state, 'open'), lte(sql`(${pendingActions.payload}->'automation'->>'until')::timestamptz`, deps.now().toISOString()))));
}

async function makeOne(deps: FeatureDeps, userId: string, p: PendingAutomation): Promise<void> {
  const request: Omit<PendingAutomation, 'until'> & { until?: string } = { ...p };
  delete request.until;
  const rows = await deps.db.select({ provider: connections.provider, mailOn: connections.mailOn, calendarOn: connections.calendarOn }).from(connections).where(and(eq(connections.userId, userId), ne(connections.status, 'disconnecting')));
  const unread = p.trigger.type === 'mail' && !rows.some((r) => r.mailOn) ? '메일' : (p.trigger.type === 'calendar' || p.action === 'event_card') && !rows.some((r) => isOAuthProvider(r.provider) && r.calendarOn) ? '일정' : null;
  const say = (text: string) => postMessage(deps.db, deps.redis, { userId, role: 'pickle', kind: 'text', body: { text }, clientId: `automation-pending:${p.until}` });
  if (unread) return void (await say(`${unread} 읽기를 허용하지 않아 자동화는 만들지 않았어요: ${p.instruction}`));
  if (await sameAutomation(deps, userId, p)) return;
  try {
    await createAndAnnounce(deps, { ...request, userId });
  } catch (e) {
    if (!(e instanceof ScheduleError)) throw e;
    await say(`자동화를 만들지 못했어요. ${e.said ?? e.message}`);
  }
}

/** 연결을 마친 뒤 부른다. 실패해도 연결의 마무리는 이어 간다. */
export async function makePending(deps: FeatureDeps, userId: string, pending: readonly PendingAutomation[]): Promise<void> {
  for (const p of pending) {
    try {
      await makeOne(deps, userId, p);
    } catch (e) {
      logFailure('automation_pending_failed', { userId }, e);
    }
  }
}
