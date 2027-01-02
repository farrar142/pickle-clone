// 일정으로 시작하는 자동화의 확인(명세 11 §8). `changed` 는 증분 동기, `before` 는 앞으로의 일정을 읽고 때가 된 것만 다시 읽어 알린다.
// 신호에는 가린 제목과 시각만 싣고, 저장하는 것은 일정 id 와 시각뿐이다.
import { and, eq, inArray, sql } from 'drizzle-orm';
import { logFailure, ReaderError } from '@pickle/agent';
import { isOff, muted, proactiveOf, sinceOn } from '@pickle/core/base/proactive.js';
import { automations as automationRows, pendingActions, users } from '@pickle/db';
import { CHECK_EVERY, DEFAULT_TIME_ZONE, instantOf, wallTime, type CalendarTrigger } from '@pickle/protocol';
import { googleCalendarWatch, type CalendarWatch, type WatchedEvent } from '../connect/calendarWatch.js';
import { outlookCalendarWatch } from '../connect/outlook.js';
import { ConnectionClosed } from '@pickle/core/connect/google.js';
import { outsideLine } from '@pickle/core/connect/mask.js';
import type { FeatureDeps, WorkerFeature } from '@pickle/core/base/feature.js';
import { notifySchedule } from '@pickle/core/schedule/runs.js';
import { postMessageTx, publishEnvelope, type Envelope } from '@pickle/events';
import type { AutomationRow, ConnectionRow, ConnectionWatcher, Signal } from '@pickle/core/base/automationContract.js';
import { makeDeadlines, type Deadline } from '../proactive/deadline.js';
import { findClashes } from '../proactive/clash.js';
import { clearGreet, comingEvents, eventDeadlines, greets, TODAY_RECORD, todayText } from '../proactive/greet.js';
import { judgeEvents } from '../proactive/judge.js';
import { closeResolved, postSuggestions, saveClashes } from '../proactive/suggestions.js';
import { droppedSince, saveWatchCursor, watchCursor } from './cursor.js';
import { readFailed } from './failure.js';
import { watchSecret } from './secrets.js';
import { closeAdded } from '../proactive/off.js';

const MINUTE = 60_000;
const DAY_MINUTES = 24 * 60;
const DAY = DAY_MINUTES * MINUTE;
/** 훑기의 기본 간격. 이보다 먼저 알릴 것이 있으면 그때 다시 본다. */
const ALL_DAY_HOUR = 8;
/** `changed` 가 시작 시각을 기억하는 일정의 수. 가까운 것부터 남긴다. */
const SEEN_MAX = 500;

/** 이 시작 시각으로 알린 일정. */
interface Told {
  id: string;
  start: string;
  allDay: boolean;
}

type Seen = Pick<Told, 'start' | 'allDay'>;

interface CalendarState {
  /** 연결 직후의 마감을 가려내지 못하기 시작한 때. */
  greetFailedAt?: string;
  token?: string;
  /** `token` 을 받은 확인의 때. 이 뒤에 생긴 일정은 새로 잡힌 것이다. */
  checkedAt?: string;
  /** 자동화마다 알린 일정. */
  told?: Record<string, Told[]>;
  /** `changed` 가 옮김의 앞 시각을 알도록 둔, 본 적 있는 앞으로의 일정(id 마다 시각만). */
  seen?: Record<string, Seen>;
  refused?: number;
  /** 새 일정의 마감 판정이 실패하기 시작한 때. */
  proactiveFailedAt?: string;
  /** 먼저 말하기가 아직 보지 못한 곳. 자동화의 위치와 따로 둔다. */
  proactiveFrom?: { token: CalendarState['token'] | null; checkedAt?: string };
  /** 찾았지만 아직 예약이 되지 않은 마감. */
  deadlines?: Deadline[];
}

/** 판정이 이만큼 이어서 실패하면 그 묶음은 건너뛴다(명세 22 §9). */
const JUDGE_GIVE_UP_MS = 60 * MINUTE;

/**
 * 앞 확인 뒤에 새로 잡힌 일정에서 마감을 찾는다(명세 22 §5). 피클이 넣은 것은 앞에서 빠졌다.
 * 모델이 답하지 않으면 `failedSince` 를 돌려준다: 먼저 말하기의 위치만 두고 다음에 다시 한다.
 */
async function newDeadlines(
  deps: FeatureDeps,
  connection: ConnectionRow,
  events: WatchedEvent[],
  o: { timeZone: string; state: CalendarState },
): Promise<{ deadlines: Deadline[]; failedSince?: string }> {
  const proactive = await proactiveOf(deps.db, connection.userId);
  if (!connection.proactiveSince || isOff(proactive, 'deadline')) return { deadlines: [] };
  const now = deps.now();
  const since = Math.max(sinceOn(proactive, 'deadline', connection.proactiveSince).getTime(), Date.parse(o.state.checkedAt ?? '') || 0);
  const day = (at: Date) => wallTime(at, o.timeZone).toISOString().slice(0, 10);
  const fresh = events
    .filter((e) => !e.cancelled && !e.declined && !e.recurring && e.start && e.created.getTime() > since && day(e.start) >= day(now) && !muted(proactive.mutes, { titles: [e.title] }))
    .map((e) => ({ key: `event:${e.seriesId ?? e.id}`, date: day(e.start!), title: e.title }));
  if (fresh.length === 0) return { deadlines: [] };
  try {
    return { deadlines: (await judgeEvents(deps, { userId: connection.userId, events: fresh })).map((e) => ({ key: e.key, date: e.date, subject: e.title })) };
  } catch (e) {
    if (!(e instanceof ReaderError)) throw e;
    logFailure('proactive_event_judge_failed', { connectionId: connection.id }, e);
    const failed = o.state.proactiveFailedAt ?? now.toISOString();
    return { deadlines: [], ...(now.getTime() - Date.parse(failed) < JUDGE_GIVE_UP_MS ? { failedSince: failed } : {}) };
  }
}

/** 말은 바로 하고, 마감을 가려내지 못하면 한 시간까지 다음 확인에서 다시 한다. */
async function greetCalendar(
  deps: FeatureDeps,
  connection: ConnectionRow,
  watch: CalendarWatch,
  o: { timeZone: string; state: CalendarState },
): Promise<{ text: string | null; deadlines: Deadline[]; failedSince?: string }> {
  const now = deps.now();
  const events = await comingEvents(deps, connection.userId, watch);
  const text = isOff(await proactiveOf(deps.db, connection.userId), 'calendar') ? null : todayText(events, { now, timeZone: o.timeZone });
  try {
    return { text, deadlines: await eventDeadlines(deps, connection, events, o.timeZone) };
  } catch (e) {
    if (!(e instanceof ReaderError)) throw e;
    logFailure('proactive_greet_calendar_failed', { connectionId: connection.id }, e);
    const failed = o.state.greetFailedAt ?? now.toISOString();
    return { text, deadlines: [], ...(now.getTime() - Date.parse(failed) < JUDGE_GIVE_UP_MS ? { failedSince: failed } : {}) };
  }
}

const triggerOfCalendar = (a: AutomationRow) => a.trigger as CalendarTrigger;

const named = (title: string, { words, except = [] }: CalendarTrigger): boolean => {
  const has = (w: string) => title.toLowerCase().includes(w.toLowerCase());
  return (words.length === 0 || words.some(has)) && !except.some(has);
};

/** 시작 [start] 의 일정을 알릴 때. 종일 일정은 시작 시각이 없어 아침 8시다: 날 단위면 N일 전, 아니면 그날. */
export function alertAt(start: Date, allDay: boolean, minutes: number, timeZone: string): Date {
  if (!allDay) return new Date(start.getTime() - minutes * MINUTE);
  const days = minutes % DAY_MINUTES === 0 ? minutes / DAY_MINUTES : 0;
  const date = wallTime(start, timeZone);
  date.setUTCDate(date.getUTCDate() - days);
  date.setUTCHours(ALL_DAY_HOUR, 0, 0, 0);
  return instantOf(date, timeZone);
}

/** 이때까지는 아직 시작 전으로 본다. 종일 일정은 첫날이 끝날 때까지다. */
const overAt = (start: Date, allDay: boolean): number => start.getTime() + (allDay ? DAY : 0);

export function eventWhen(start: Date, allDay: boolean, timeZone: string): string {
  const d = wallTime(start, timeZone);
  const day = `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 (${'일월화수목금토'[d.getUTCDay()]})`;
  return allDay ? `${day} 종일` : `${day} ${d.toISOString().slice(11, 16)}`;
}

const titleText = (title: string): string => `「${outsideLine(title, 60) || '(제목 없음)'}」`;

/** 피클이 카드로 넣은 일정의 id 는 요청 id 에서 `-` 를 뺀 것이다. */
async function addedByPickle(deps: FeatureDeps, userId: string, ids: string[]): Promise<Set<string>> {
  const hex = ids.filter((id) => /^[0-9a-f]{32}$/.test(id));
  if (ids.length === 0) return new Set();
  const plain = sql<string>`replace(${pendingActions.id}::text, '-', '')`;
  const rows = await deps.db
    .select({ id: plain })
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'calendar_add'), inArray(plain, hex.length ? hex : [''])));
  // 카드 없이 넣은 일정의 id 는 「되돌리기」가 지울 대상에 적혀 있다.
  const written = sql<string>`${pendingActions.payload}#>>'{google,eventId}'`;
  const direct = await deps.db
    .select({ id: written })
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, userId), sql`${pendingActions.payload}->>'undo' = 'true'`, inArray(written, ids)));
  return new Set([...rows, ...direct].map((r) => r.id));
}

/**
 * 기억할 일정의 시작 시각. [changed] 는 바뀌었다고 온 것이라 덮어쓰고, [listed] 는 모르는 것만 더한다:
 * 두 읽기 사이에 옮긴 것은 다음 확인에서 앞 시각과 함께 말해야 한다. 시작한 것과 지운 것은 버린다.
 */
function remember(known: Record<string, Seen>, listed: WatchedEvent[], changed: WatchedEvent[], now: number): Record<string, Seen> {
  const seen = new Map(Object.entries(known));
  const put = (e: WatchedEvent) => {
    if (e.cancelled || !e.start || e.recurring) seen.delete(e.id);
    else seen.set(e.id, { start: e.start.toISOString(), allDay: e.allDay });
  };
  for (const e of listed) if (!seen.has(e.id)) put(e);
  changed.forEach(put);
  const coming = [...seen].filter(([, s]) => overAt(new Date(s.start), s.allDay) > now);
  return Object.fromEntries(coming.sort(([, a], [, b]) => Date.parse(a.start) - Date.parse(b.start)).slice(0, SEEN_MAX));
}

/** `changed` 의 신호. 되풀이 일정은 묶음 하나에 한 번이다. */
function changedSignals(connectionId: string, a: AutomationRow, events: WatchedEvent[], o: { timeZone: string; since?: string; seen: Record<string, Seen>; told: Told[] }): Signal[] {
  const { timeZone } = o;
  /** 앞 확인 뒤에 생긴 일정. 자동화의 기준보다 먼저 있던 것은 새 것이 아니다. */
  const fresh = (e: WatchedEvent) => e.created.getTime() > Math.max(a.baselineAt!.getTime(), Date.parse(o.since ?? '') || 0);
  const said = (e: WatchedEvent): string => {
    if (e.cancelled) return `일정이 취소됐어요 — ${titleText(e.title)}`;
    const when = e.start && !e.recurring ? eventWhen(e.start, e.allDay, timeZone) : null;
    const was = o.seen[e.id] ?? o.told.find((t) => t.id === e.id);
    if (was && when && Date.parse(was.start) !== e.start!.getTime()) return `일정이 옮겨졌어요 — ${titleText(e.title)} ${eventWhen(new Date(was.start), was.allDay, timeZone)} → ${when}`;
    return `${fresh(e) ? '새 일정이 잡혔어요' : '일정이 바뀌었어요'} — ${titleText(e.title)}${when ? ` ${when}` : ''}`;
  };
  const series = new Map<string, WatchedEvent>();
  for (const e of events) {
    if (!a.baselineAt || e.declined || e.updated < a.baselineAt || !named(e.title, triggerOfCalendar(a))) continue;
    const key = e.seriesId ?? e.id;
    const kept = series.get(key);
    if (!kept || kept.updated < e.updated) series.set(key, e);
  }
  return [...series].map(([key, e]) => ({
    dedupeKey: `calendar:${connectionId}:${key}:${e.updated.toISOString()}`,
    summary: said(e),
    ...(e.start && !e.recurring ? { eventAt: e.start } : {}),
  }));
}

interface Before {
  signals: Signal[];
  told: Told[];
  nextCheckAt?: Date;
}

/** `before` 의 신호: 알린 일정의 옮김·취소와, 알릴 때가 된 일정. */
async function beforeSignals(
  deps: FeatureDeps,
  o: { connectionId: string; automation: AutomationRow; watch: CalendarWatch; events: WatchedEvent[]; told: Told[]; timeZone: string },
): Promise<Before> {
  const { automation: a, watch, events, timeZone, connectionId } = o;
  const trigger = triggerOfCalendar(a) as CalendarTrigger & { when: 'before' };
  const now = deps.now().getTime();
  const signals: Signal[] = [];
  const told = new Map<string, Told>();
  const listed = new Map(events.map((e) => [e.id, e]));
  const tell = async (key: string, summary: string, eventAt: Date) => {
    // 작업 자동화에 옮김·취소를 신호로 주면 작업이 시작되므로 말만 한다.
    if (a.action !== 'task') return void signals.push({ dedupeKey: key, summary, eventAt });
    await notifySchedule(deps, { userId: a.userId, scheduleId: a.id, clientId: `${key}:${a.id}`, text: summary, marks: { tainted: true, outsideAt: null } });
  };

  for (const t of o.told) {
    const was = new Date(t.start);
    if (now >= overAt(was, t.allDay)) continue;
    const seen = listed.get(t.id);
    const e = seen && seen.start?.getTime() === was.getTime() && !seen.cancelled && !seen.declined ? seen : await watch.get(t.id);
    if (!e || e.cancelled || e.declined || !e.start) {
      await tell(`calendar-cancel:${connectionId}:${t.id}:${t.start}`, `${e?.title ? `${titleText(e.title)} 일정이` : '알려 드린 일정이'} 취소됐어요`, was);
    } else if (e.start.getTime() !== was.getTime()) {
      await tell(`calendar-moved:${connectionId}:${t.id}:${e.start.toISOString()}`, `${titleText(e.title)} 일정이 옮겨졌어요 — ${eventWhen(was, t.allDay, timeZone)} → ${eventWhen(e.start, e.allDay, timeZone)}`, e.start);
      // 새 때가 벌써 알릴 때 안쪽이면 이것으로 알린 것이다. 아니면 그때 다시 알린다.
      if (alertAt(e.start, e.allDay, trigger.minutes, timeZone).getTime() <= now) told.set(t.id, { id: t.id, start: e.start.toISOString(), allDay: e.allDay });
    } else {
      told.set(t.id, t);
    }
  }

  let next: number | undefined;
  for (const listedEvent of events) {
    const { id, start, allDay } = listedEvent;
    if (!start || listedEvent.cancelled || listedEvent.declined || now >= overAt(start, allDay) || !named(listedEvent.title, trigger)) continue;
    if (told.get(id)?.start === start.toISOString()) continue;
    const at = alertAt(start, allDay, trigger.minutes, timeZone).getTime();
    if (at > now) {
      if (at - now < CHECK_EVERY.calendar) next = Math.min(next ?? at, at);
      continue;
    }
    // 보내기 직전에 다시 읽어 그 시각 그대로일 때만 알린다.
    const e = await watch.get(id);
    if (!e || e.cancelled || e.declined || e.start?.getTime() !== start.getTime()) continue;
    signals.push({ dedupeKey: `calendar-before:${connectionId}:${id}:${start.toISOString()}`, summary: `일정 — ${titleText(e.title)} ${eventWhen(start, allDay, timeZone)}`, eventAt: start });
    told.set(id, { id, start: start.toISOString(), allDay });
  }
  return { signals, told: [...told.values()], ...(next === undefined ? {} : { nextCheckAt: new Date(next) }) };
}

export const calendarWatcher: ConnectionWatcher = {
  trigger: 'calendar',
  async check(deps, { connection, automations }) {
    const now = deps.now();
    const state = watchCursor<CalendarState>(connection.cursors, 'calendar') ?? {};
    const save = (value: CalendarState) => (tx: Parameters<typeof saveWatchCursor>[0]) => saveWatchCursor(tx, connection.id, 'calendar', value);
    try {
      const [user] = await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, connection.userId));
      const timeZone = user?.timezone ?? DEFAULT_TIME_ZONE;
      const secret = await watchSecret(deps, connection);
      if (secret.provider === 'naver') return { automations: [] };
      const url = secret.provider === 'google' ? deps.connect.google?.calendarUrl : deps.connect.microsoft?.graphUrl;
      if (!url) throw new ConnectionClosed('error');
      const watch = (secret.provider === 'google' ? googleCalendarWatch : outlookCalendarWatch)(url, secret.call, timeZone);

      const changed = automations.filter((a) => triggerOfCalendar(a).when === 'changed');
      const before = automations.filter((a) => triggerOfCalendar(a).when === 'before');
      const next: CalendarState = {};
      let events: WatchedEvent[] = [];
      let all: WatchedEvent[] | undefined;
      let updated: WatchedEvent[] = [];
      // 먼저 말하기가 앞에서 보지 못했으면 그 자리부터 다시 본다.
      let unseen: WatchedEvent[] | undefined;
      // 먼저 말하기는 자동화가 없어도 새 일정을 본다.
      const watching = !!connection.proactiveSince;
      if (changed.length > 0 || watching) {
        // 보고 있던 자동화가 하나도 없으면 남은 위치를 잇지 않고 지금부터 본다.
        const got = await watch.changes(watching || changed.some((a) => a.baselineAt) ? (state.token ?? null) : null);
        next.token = got.token;
        next.checkedAt = now.toISOString();
        all = got.all;
        updated = got.events;
        const mine = await addedByPickle(deps, connection.userId, got.events.flatMap((e) => [e.id, ...(e.origin ? [e.origin] : [])]));
        events = got.events.filter((e) => !mine.has(e.id) && !mine.has(e.origin ?? ''));
        if (state.proactiveFrom) {
          const again = (await watch.changes(state.proactiveFrom.token ?? null)).events;
          const own = await addedByPickle(deps, connection.userId, again.flatMap((e) => [e.id, ...(e.origin ? [e.origin] : [])]));
          unseen = again.filter((e) => !own.has(e.id) && !own.has(e.origin ?? ''));
        }
      }
      const furthest = Math.max(0, ...before.map((a) => (triggerOfCalendar(a) as { minutes: number }).minutes));
      const coming = before.length > 0 ? await watch.list(now, new Date(now.getTime() + furthest * MINUTE + DAY)) : [];

      const from = state.proactiveFrom ?? { token: state.token ?? null, checkedAt: state.checkedAt };
      const proactive = await newDeadlines(deps, connection, unseen ?? events, { timeZone, state: { ...state, checkedAt: from.checkedAt } });
      if (proactive.failedSince) Object.assign(next, { proactiveFailedAt: proactive.failedSince, proactiveFrom: from });

      // 새 연결은 오늘 남은 일정을 말하고 앞으로의 마감을 잡는다. 메일의 첫 읽기를 기다리지 않는다.
      const greet = watching && greets(connection, 'calendar') ? await greetCalendar(deps, connection, watch, { timeZone, state }) : null;
      if (greet?.failedSince) next.greetFailedAt = greet.failedSince;

      // 마감은 위치를 넘기는 트랜잭션에 함께 적는다. 앞에서 못 만든 것도 같이 다시 한다.
      const deadlines = [...(state.deadlines ?? []), ...proactive.deadlines, ...(greet?.deadlines ?? [])];
      if (deadlines.length > 0) next.deadlines = deadlines;

      // 전체를 다시 읽었으면 앞의 기억은 버린다.
      if (changed.length > 0) next.seen = remember(all ? {} : (state.seen ?? {}), [...(all ?? []), ...coming], updated, now.getTime());

      const results = [];
      for (const a of changed) results.push({ automationId: a.id, signals: changedSignals(connection.id, a, events, { timeZone, since: state.checkedAt, seen: state.seen ?? {}, told: Object.values(state.told ?? {}).flat() }), waiting: null });
      for (const a of before) {
        // 첫 확인은 기준만 잡는다. 벌써 알릴 때가 지난 것은 다음 확인에서 알린다.
        if (!a.baselineAt) {
          results.push({ automationId: a.id, signals: [], waiting: null });
          continue;
        }
        const got = await beforeSignals(deps, { connectionId: connection.id, automation: a, watch, events: coming, told: state.told?.[a.id] ?? [], timeZone });
        if (got.told.length > 0) (next.told ??= {})[a.id] = got.told;
        results.push({ automationId: a.id, signals: got.signals, waiting: null, ...(got.nextCheckAt ? { nextCheckAt: got.nextCheckAt } : {}) });
      }
      // 자동화의 신호가 된 일정은 자동화의 알림만 낸다(명세 22 §4).
      const alerted = results.flatMap((r) => r.signals.map((s) => s.dedupeKey));
      const unsaid = events.filter((e) => !alerted.some((k) => k.startsWith(`calendar:${connection.id}:${e.seriesId ?? e.id}:`)));
      const clashes = watching ? await findClashes(deps, { userId: connection.userId, since: connection.proactiveSince!, watch, events: unsaid }) : [];
      const envs: Envelope[] = [];
      const commit = async (tx: Parameters<typeof saveWatchCursor>[0]) => {
        const dropped = await droppedSince(tx, automations);
        const value: CalendarState = { ...next, told: { ...next.told } };
        // 버려진 결과의 일정은 알린 것으로 적지 않는다. 다음 확인에서 다시 알린다.
        for (const { before: a } of dropped) {
          delete value.told![a.id];
          if (state.told?.[a.id]) value.told![a.id] = state.told[a.id]!;
        }
        if (dropped.some(({ before: a, on }) => on && a.baselineAt && triggerOfCalendar(a).when === 'changed')) Object.assign(value, { token: state.token, checkedAt: state.checkedAt, seen: state.seen });
        await save(value)(tx);
        if (greet && !greet.failedSince) await clearGreet(tx, connection.id, 'calendar');
        if (greet?.text) {
          const said = await postMessageTx(tx, { userId: connection.userId, role: 'pickle', kind: 'text', body: { text: greet.text, external: true, record: TODAY_RECORD }, clientId: `greet-calendar:${connection.id}` });
          if (said.env) envs.push(said.env);
        }
        await saveClashes(tx, { userId: connection.userId, connectionId: connection.id, clashes, timeZone, now });
        // 미리 알림은 시작이 지나면 못 보내므로 다음 간격을 기다리지 않는다.
        const again = dropped.filter((d) => d.on).map((d) => d.before.id);
        if (again.length > 0) await tx.update(automationRows).set({ nextCheckAt: now }).where(inArray(automationRows.id, again));
      };
      const after = async () => {
        for (const env of envs) await publishEnvelope(deps.redis, connection.userId, env);
        await closeResolved(deps, { userId: connection.userId, connectionId: connection.id, changed: updated });
        await closeAdded(deps, connection.userId, updated, timeZone);
        await postSuggestions(deps, connection.userId, { deadlines: await makeDeadlines(deps, connection.userId, connection.id, 'calendar', deadlines) });
      };
      return { automations: results, commit, after };
    } catch (e) {
      return readFailed(e, { connectionId: connection.id, automations, now, refused: state.refused ?? 0, saveRefused: (refused) => save({ ...state, refused }) });
    }
  },
};

export const calendarWatchFeature: WorkerFeature = { name: 'automation-calendar', watchers: [calendarWatcher] };
