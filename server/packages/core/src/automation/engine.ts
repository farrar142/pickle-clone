// 자동화의 30초 훑기와 확인 job(명세 11 §5·§6). 주기는 훑기가 바로 신호를 적고, 바깥을 보는 것은 큐에 넣는다.
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, ne, notExists, or, sql } from 'drizzle-orm';
import { logFailure } from '@pickle/agent';
import { automationEvents, automations, automationUsage, connections, scheduleRuns, users } from '@pickle/db';
import { cancelAutomationRunsTx, lockScheduleOwner, optionsOf, postMessage, publishEvent, ScheduleError, triggerOf, UNFINISHED_RUNS, updateAutomation, watchedPage } from '@pickle/events';
import { CHECK_EVERY, endsText, MISS_AFTER_MS, nextCycleAt, type AutomationPausedReason, type AutomationWaiting } from '@pickle/protocol';
import type { AutomationJob } from '@pickle/queues';
import type { FeatureDeps } from '../base/feature.js';
import { notifySchedule } from '../schedule/runs.js';
import { closeDroppedRuns } from '../schedule/taskRun.js';
import { NeedsComputer, type AutomationRow, type Checked, type CheckResult, type ConnectionRow, type Watcher } from '../base/automationContract.js';
import { dispatchEvent, redispatch } from './dispatch.js';
import { automationMarks } from '../base/automationMarks.js';
import { AUTOMATION_PUSH_TITLE } from './notices.js';
import { startLogin } from './login.js';
import { markColumns } from '../base/marks.js';
import { webEveryMs } from './seats.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 마지막 확인이 이만큼 지나도 안 끝나면 확인 없이 끝낸다. */
const LAST_CHECK_WAIT_MS = 15 * MINUTE;
const LEASE = { connection: 4 * MINUTE, web: 10 * MINUTE };
/** 이만큼 지난 새 신호는 잇기가 끊긴 것으로 보고 다시 잇는다. */
const REDISPATCH_AFTER_MS = MINUTE;
const EVENT_KEEP_MS = 30 * DAY;
const DELETED_KEEP_MS = 90 * DAY;
const CLAIM_BATCH = 200;

const PAUSED_TEXT: Record<AutomationPausedReason, string> = {
  user: '멈췄어요',
  login: '로그인하지 못해 멈췄어요',
  code: '인증이 필요해 멈췄어요',
  human: '사이트가 사람 확인을 요구해 멈췄어요',
  blocked: '사이트가 막아 멈췄어요',
  robots: '사이트가 자동 확인을 허락하지 않아 멈췄어요',
  gone: '페이지가 없어져 멈췄어요',
  unreadable: '읽을 수 없어 멈췄어요',
  computer_limit: '컴퓨터가 필요한 지켜보기는 하나만 돼서 멈췄어요',
  failures: '잇따라 실패해 멈췄어요',
  disconnected: '연결이 끊겨 멈췄어요',
  reset: '비밀번호를 다시 정해서 멈췄어요',
};

const WAITING_TEXT: Record<AutomationWaiting, string> = {
  access: '접근 유지 기간이 지나 기다리고 있어요. 앱을 열면 이어 갑니다',
  reauth: '다시 연결해 주시면 이어 갑니다',
  reading_off: '읽기가 꺼져 있어 기다리고 있어요',
};

/** 지켜보기가 멈춘 뒤 사용자가 할 수 있는 일. 로그인·인증번호는 로그인 카드가 말한다. */
const OTHER_URL = '다른 주소로 다시 부탁해 주세요';
const PAUSED_HINT: Partial<Record<AutomationPausedReason, string>> = {
  blocked: OTHER_URL,
  human: '직접 확인한 뒤 ‘다시 켜 줘’라고 해 주세요',
  robots: OTHER_URL,
  unreadable: OTHER_URL,
  gone: '주소를 확인해서 맞는 주소로 다시 부탁해 주세요',
  failures: '잠시 뒤 ‘다시 켜 줘’라고 해 주세요',
  computer_limit: '작업 컴퓨터로 보는 다른 지켜보기를 지우고 ‘다시 켜 줘’라고 해 주세요',
};

/** 첫 확인의 결과 말풍선. 다시 켠 뒤에도 같은 id 라 되풀이하지 않는다. */
export const firstSaidId = (automationId: string): string => `automation-first:${automationId}`;

/** 폰을 울리지 않고 하루 알림 수에도 세지 않는다. */
async function sayFirst(deps: FeatureDeps, a: AutomationRow, text: string): Promise<void> {
  const body = { text: `자동화 「${a.title}」\n${text}`, automationId: a.id, external: true };
  await postMessage(deps.db, deps.redis, { userId: a.userId, role: 'pickle', kind: 'text', body, clientId: firstSaidId(a.id), ...markColumns(automationMarks(a)) });
}

const updated = (deps: FeatureDeps, a: AutomationRow) => publishEvent(deps.db, deps.redis, a.userId, 'schedule.updated', { scheduleId: a.id });

/** 멈춤·기다림의 말. 지켜보기는 페이지 이름 줄을 더하되, 바깥 글이라 모델에 싣는 글에서는 뺀다. */
function saidOf(a: AutomationRow, what: string, hint?: string): { text: string; modelText?: string } {
  const head = `${what}: 「${a.title}」`;
  const plain = [head, ...(hint ? [hint] : [])].join('\n');
  const page = watchedPage(a);
  return page ? { text: [head, page, ...(hint ? [hint] : [])].join('\n'), modelText: plain } : { text: plain };
}

export const tellAutomation = (deps: FeatureDeps, a: AutomationRow, clientId: string, what: string, hint?: string) =>
  notifySchedule(deps, { userId: a.userId, scheduleId: a.id, clientId, ...saidOf(a, what, hint), marks: automationMarks(a) });

/** 로그인 때문에 멈춘 지켜보기의 카드 말풍선. 앱이 그 아래에 「이어서 로그인」「그만 지켜보기」를 붙인다. */
async function loginCard(deps: FeatureDeps, a: AutomationRow, what: string): Promise<void> {
  const body = { ...saidOf(a, what, '채팅에서 로그인한 뒤 ‘다시 켜 줘’라고 해도 돼요'), automationId: a.id, automationCard: 'login' };
  const { created } = await postMessage(deps.db, deps.redis, { userId: a.userId, role: 'pickle', kind: 'text', body, clientId: `automation-paused:${a.id}:${a.version}`, ...markColumns(automationMarks(a)) });
  if (created) await deps.push.sendNotice?.(a.userId, { type: 'schedule', scheduleId: a.id, title: AUTOMATION_PUSH_TITLE });
}

export async function pauseAutomation(deps: FeatureDeps, a: AutomationRow, reason: AutomationPausedReason): Promise<void> {
  const rows = await deps.db
    .update(automations)
    .set({ state: 'paused', pausedReason: reason, nextCheckAt: null, version: a.version + 1 })
    .where(and(eq(automations.id, a.id), eq(automations.state, 'on'), eq(automations.version, a.version)))
    .returning({ id: automations.id });
  if (rows.length === 0) return;
  if (triggerOf(a).type === 'web' && (reason === 'login' || reason === 'code')) await loginCard(deps, a, PAUSED_TEXT[reason]);
  else await tellAutomation(deps, a, `automation-paused:${a.id}:${a.version}`, PAUSED_TEXT[reason], triggerOf(a).type === 'web' ? PAUSED_HINT[reason] : undefined);
  await updated(deps, a);
}

/** 기다리기 시작할 때 한 번만 알린다. */
async function setWaiting(deps: FeatureDeps, a: AutomationRow, waiting: AutomationWaiting | null): Promise<void> {
  if (a.waiting === waiting) return;
  await deps.db.update(automations).set({ waiting }).where(eq(automations.id, a.id));
  if (waiting && !a.waiting) await tellAutomation(deps, a, `automation-waiting:${a.id}:${a.version}:${waiting}`, WAITING_TEXT[waiting]);
  await updated(deps, a);
}

const onWhere = and(eq(automations.state, 'on'), isNull(automations.deletedAt));
const triggerType = sql<string>`${automations.trigger}->>'type'`;

/** 정한 때가 된 것을 다시 켜거나 멈춘다. 말풍선만 내고 폰은 울리지 않는다. */
async function applySwitches(deps: FeatureDeps): Promise<void> {
  const now = deps.now();
  const reached = (key: 'resumeAt' | 'pauseAt') => sql`(${automations.options}->>${sql.raw(`'${key}'`)})::timestamptz <= ${now.toISOString()}::timestamptz`;
  const due = await deps.db
    .select()
    .from(automations)
    .where(and(isNull(automations.deletedAt), or(and(eq(automations.state, 'paused'), reached('resumeAt')), and(eq(automations.state, 'on'), reached('pauseAt')))))
    .limit(CLAIM_BATCH);
  for (const a of due) {
    const on = a.state === 'paused';
    const { resumeAt, pauseAt } = optionsOf(a);
    const later = on ? pauseAt : resumeAt;
    const say = (text: string) => postMessage(deps.db, deps.redis, { userId: a.userId, role: 'pickle', kind: 'text', body: { text: `자동화 「${a.title}」\n${text}`, automationId: a.id }, clientId: `automation-switch:${a.id}:${a.version}`, ...markColumns(automationMarks(a)) });
    try {
      // 함께 정해 둔 다른 쪽 때는 남긴다.
      const other = later && Date.parse(later) > now.getTime() ? { [on ? 'pauseAt' : 'resumeAt']: new Date(later) } : {};
      await updateAutomation(deps.db, deps.redis, { userId: a.userId, id: a.id, version: a.version, state: on ? 'on' : 'paused', ...other }, now);
      await say(on ? '말씀하신 때가 돼서 다시 켰어요.' : '말씀하신 때가 돼서 멈췄어요.');
    } catch (e) {
      if (!(e instanceof ScheduleError)) {
        logFailure('automation_switch_failed', { automationId: a.id }, e);
        continue;
      }
      if (e.code === 'version' || e.code === 'not_found') continue;
      await deps.db.update(automations).set({ options: sql`${automations.options} - 'resumeAt'`, version: a.version + 1 }).where(and(eq(automations.id, a.id), eq(automations.version, a.version)));
      await say(`다시 켜지 못했어요. ${e.code === 'disconnected' ? '연결이 없어요. 다시 연결한 뒤 ‘다시 켜 줘’라고 해 주세요.' : e.message}`);
      await updated(deps, a);
    }
  }
}

/** 때가 된 주기: 회차를 신호로 적고 다음 때로 옮긴다. */
async function claimCycles(deps: FeatureDeps): Promise<void> {
  const now = deps.now();
  const due = await deps.db
    .select({ id: automations.id, userId: automations.userId })
    .from(automations)
    .where(and(onWhere, eq(triggerType, 'cycle'), lte(automations.nextCheckAt, now)))
    .orderBy(asc(automations.nextCheckAt))
    .limit(CLAIM_BATCH);
  for (const d of due) {
    try {
      const made = await deps.db.transaction(async (tx) => {
        const user = await lockScheduleOwner(tx, d.userId);
        const [a] = await tx.select().from(automations).where(and(eq(automations.id, d.id), onWhere, lte(automations.nextCheckAt, now))).for('update', { skipLocked: true });
        if (!user || !a) return null;
        const trigger = triggerOf(a);
        if (trigger.type !== 'cycle') return null;
        const at = a.nextCheckAt!;
        const { endsAt } = optionsOf(a);
        // 끝나는 때 뒤의 회차는 돌지 않는다.
        if (endsAt && at.getTime() > Date.parse(endsAt)) return null;
        await tx.update(automations).set({ nextCheckAt: nextCycleAt(trigger, user.timezone, now, at) }).where(eq(automations.id, a.id));
        // 서버가 꺼져 놓친 회차는 적기만 한다.
        const missed = now.getTime() - at.getTime() > MISS_AFTER_MS.repeating;
        const [event] = await tx
          .insert(automationEvents)
          .values({ automationId: a.id, dedupeKey: `cycle:${at.toISOString()}`, summary: a.instruction, status: missed ? 'skipped' : 'new', createdAt: now })
          .onConflictDoNothing()
          .returning({ id: automationEvents.id });
        return event ?? null;
      });
      if (made) await dispatchEvent(deps, made.id);
    } catch (e) {
      logFailure('automation_cycle_failed', { automationId: d.id }, e);
    }
  }
}

/** 메일·일정: 때가 된 자동화의 사용자마다 연결 하나에 job 하나. 연결이 없거나 읽기가 꺼졌으면 확인하지 않는다. */
async function claimConnections(deps: FeatureDeps, trigger: 'mail' | 'calendar'): Promise<void> {
  const now = deps.now();
  const due = await deps.db.select().from(automations).where(and(onWhere, eq(triggerType, trigger), lte(automations.nextCheckAt, now))).orderBy(asc(automations.nextCheckAt)).limit(CLAIM_BATCH);
  for (const userId of new Set(due.map((a) => a.userId))) {
    const mine = due.filter((a) => a.userId === userId);
    try {
      const all = await deps.db.select().from(connections).where(and(eq(connections.userId, userId), ne(connections.status, 'disconnecting')));
      if (all.length === 0) {
        for (const a of mine) await pauseAutomation(deps, a, 'disconnected');
        continue;
      }
      const later = () => deps.db.update(automations).set({ nextCheckAt: new Date(now.getTime() + CHECK_EVERY[trigger]) }).where(inArray(automations.id, mine.map((a) => a.id)));
      const reading = all.filter((c) => (trigger === 'mail' ? c.mailOn : c.calendarOn));
      const usable = reading.filter((c) => c.status === 'connected');
      if (usable.length === 0) {
        await later();
        for (const a of mine) await setWaiting(deps, a, reading.length === 0 ? 'reading_off' : 'reauth');
        continue;
      }
      // 메일과 일정은 연결의 임대 하나를 나눠 쓴다. 다른 쪽이 쥐고 있으면 때를 옮기지 않고 다음 훑기에서 다시 한다.
      let covered = true;
      for (const c of usable) {
        const jobId = `watch-${c.id}-${trigger}`;
        const free = await deps.db
          .update(connections)
          .set({ watchLeaseUntil: new Date(now.getTime() + LEASE.connection) })
          .where(and(eq(connections.id, c.id), or(isNull(connections.watchLeaseUntil), lte(connections.watchLeaseUntil, now))))
          .returning({ id: connections.id });
        if (free.length > 0) await deps.queues.automations.add('check', { kind: 'connection', userId, connectionId: c.id, trigger }, { jobId });
        else if (!(await deps.queues.automations.getJob(jobId))) covered = false;
      }
      if (covered) await later();
    } catch (e) {
      logFailure('automation_claim_failed', { userId, trigger }, e);
    }
  }
}

async function claimWeb(deps: FeatureDeps): Promise<void> {
  const now = deps.now();
  const due = await deps.db
    .select()
    .from(automations)
    .where(and(onWhere, eq(triggerType, 'web'), lte(automations.nextCheckAt, now), or(isNull(automations.leaseUntil), lte(automations.leaseUntil, now))))
    .orderBy(asc(automations.nextCheckAt))
    .limit(CLAIM_BATCH);
  for (const a of due) {
    try {
      const claimed = await deps.db
        .update(automations)
        .set({ leaseUntil: new Date(now.getTime() + LEASE.web), nextCheckAt: new Date(now.getTime() + webEveryMs(a.trigger, a.method ?? 'fetch')) })
        .where(and(eq(automations.id, a.id), onWhere, lte(automations.nextCheckAt, now), or(isNull(automations.leaseUntil), lte(automations.leaseUntil, now))))
        .returning({ id: automations.id });
      if (claimed.length > 0) await deps.queues.automations.add('check', { kind: 'web', userId: a.userId, automationId: a.id }, { jobId: `web-${a.id}` });
    } catch (e) {
      logFailure('automation_claim_failed', { automationId: a.id }, e);
    }
  }
}

const endsAtSql = sql<string>`(${automations.options}->>'endsAt')::timestamptz`;

/**
 * 끝나는 때가 된 것은 바로 한 번 더 확인하게 한다. 끝나기 직전에 온 것을 놓치지 않기 위해서다.
 * 주기는 볼 것이 없어 때가 된 회차만 돌고 끝난다.
 */
async function startClosing(deps: FeatureDeps): Promise<void> {
  const now = deps.now();
  await deps.db
    .update(automations)
    .set({
      options: sql`${automations.options} || '{"closing": true}'::jsonb`,
      nextCheckAt: sql`CASE WHEN ${triggerType} = 'cycle' THEN ${automations.nextCheckAt} ELSE ${now.toISOString()}::timestamptz END`,
    })
    .where(and(onWhere, lte(endsAtSql, now.toISOString()), sql`NOT ${automations.options} ? 'closing'`));
}

/** 마지막 확인을 마친(또는 더 기다리지 않는) 것을 끝내고 채팅에 말한다. 폰은 울리지 않고 하루 알림 수에도 세지 않는다. */
export async function endDue(deps: FeatureDeps): Promise<void> {
  const now = deps.now();
  const due = await deps.db
    .select({ a: automations, timezone: users.timezone })
    .from(automations)
    .innerJoin(users, eq(users.id, automations.userId))
    .where(
      and(
        onWhere,
        sql`${automations.options} ? 'closing'`,
        or(sql`${automations.options} ? 'checkedLast'`, eq(triggerType, 'cycle'), lte(endsAtSql, new Date(now.getTime() - LAST_CHECK_WAIT_MS).toISOString())),
        // 찾은 것을 다 전한 뒤에 끝낸다.
        notExists(deps.db.select({ x: sql`1` }).from(automationEvents).where(and(eq(automationEvents.automationId, automations.id), eq(automationEvents.status, 'new')))),
      ),
    )
    .limit(CLAIM_BATCH);
  for (const { a, timezone } of due) {
    try {
      const ended = await deps.db
        .update(automations)
        .set({ state: 'ended', nextCheckAt: null, waiting: null, version: a.version + 1 })
        .where(and(eq(automations.id, a.id), onWhere, eq(automations.version, a.version)))
        .returning({ id: automations.id });
      if (ended.length === 0) continue;
      const [told] = await deps.db.select({ id: automationEvents.id }).from(automationEvents).where(and(eq(automationEvents.automationId, a.id), inArray(automationEvents.status, ['delivered', 'held']))).limit(1);
      const text = [`자동화 「${a.title}」`, `${endsText(new Date(optionsOf(a).endsAt!), timezone, now)}라 끝냈어요.${told ? '' : ' 그동안 알린 것은 없었어요.'}`].join('\n');
      await postMessage(deps.db, deps.redis, { userId: a.userId, role: 'pickle', kind: 'text', body: { text, automationId: a.id }, clientId: `automation-ended:${a.id}:${a.version}`, ...markColumns(automationMarks(a)) });
      await updated(deps, a);
    } catch (e) {
      logFailure('automation_end_failed', { automationId: a.id }, e);
    }
  }
}

/** 확인 결과를 적는다: 커서·값·기준·신호를 한 트랜잭션에. 확인하는 동안 멈췄거나 고친 것은 버린다. */
export async function commitCheck(deps: FeatureDeps, loaded: AutomationRow[], result: CheckResult): Promise<void> {
  const now = deps.now();
  const cards = new Map<string, () => Promise<void>>();
  const applied: { automation: AutomationRow; checked: Checked }[] = [];
  const events: string[] = [];
  const baselined: AutomationRow[] = [];
  await deps.db.transaction(async (tx) => {
    const rows = loaded.length > 0 ? await tx.select().from(automations).where(inArray(automations.id, loaded.map((a) => a.id))).for('update') : [];
    await result.commit?.(tx);
    for (const checked of result.automations) {
      const before = loaded.find((a) => a.id === checked.automationId);
      const row = rows.find((a) => a.id === checked.automationId);
      if (!before || !row || row.deletedAt || row.state !== 'on' || row.version !== before.version) continue;
      // 이번에 읽은 페이지 이름을 멈춤 말풍선이 쓴다.
      applied.push({ automation: checked.watchState === undefined ? row : { ...row, watchState: checked.watchState }, checked });
      const set = {
        ...(checked.watchState !== undefined ? { watchState: checked.watchState } : {}),
        ...(checked.method ? { method: checked.method } : {}),
        // 확인하는 사이에 당긴 것은 덮지 않는다.
        ...(checked.nextCheckAt && row.nextCheckAt?.getTime() === before.nextCheckAt?.getTime() ? { nextCheckAt: checked.nextCheckAt } : {}),
        ...(!checked.notChecked && !checked.pause && !checked.waiting && !row.baselineAt ? { baselineAt: now } : {}),
        // 마감을 걸기 전에 읽은 확인은 마지막 확인이 아니다. 볼 수 없어 멈출 것도 마지막이면 끝낸다.
        ...(optionsOf(before).closing && !checked.notChecked && !checked.waiting ? { options: { ...optionsOf(row), checkedLast: true as const } } : {}),
      };
      if (Object.keys(set).length > 0) await tx.update(automations).set(set).where(eq(automations.id, row.id));
      // 컴퓨터로 보는 것은 다음 확인을 다시 적은 뒤에 `computerCheck` 가 알린다.
      if (set.baselineAt && (checked.method ?? row.method) !== 'computer') baselined.push(row);
      for (const s of checked.signals) {
        const [event] = await tx
          .insert(automationEvents)
          .values({ automationId: row.id, dedupeKey: s.dedupeKey, threadKey: s.threadKey ?? null, summary: s.summary, eventAt: s.eventAt ?? null, createdAt: now })
          .onConflictDoNothing()
          .returning({ id: automationEvents.id });
        if (!event) continue;
        events.push(event.id);
        if (s.card) cards.set(event.id, s.card);
      }
    }
  });
  await result.after?.().catch((e) => logFailure('automation_after_failed', {}, e));
  // 「확인 중」이 끝난 것을 열린 화면이 다시 읽는다.
  for (const a of baselined) await updated(deps, a);
  for (const { automation, checked } of applied) {
    if (checked.first && !automation.baselineAt) await sayFirst(deps, automation, checked.first);
  }
  for (const id of events) await dispatchEvent(deps, id, cards.get(id)).catch((e) => logFailure('automation_dispatch_failed', { eventId: id }, e));
  for (const { automation, checked } of applied) {
    if (checked.waiting !== undefined) await setWaiting(deps, automation, checked.waiting);
    if (checked.pause && !optionsOf(automation).closing) await pauseAutomation(deps, automation, checked.pause);
  }
  if (loaded.some((a) => optionsOf(a).closing)) await endDue(deps);
}

/** `automations` 큐의 확인 job 하나. 끝나면(던져도) 임대를 놓는다. [automationsOn] 이 false 면 연결 확인에 자동화를 넣지 않는다. */
export async function runAutomationJob(deps: FeatureDeps, watchers: readonly Watcher[], job: AutomationJob, automationsOn = true): Promise<void> {
  if (job.kind === 'login') return startLogin(deps, job);
  // 내가 시작할 때의 임대만 놓는다. 늦게 끝난 사이에 다른 job 이 새로 잡았으면 그대로 둔다.
  const [held] =
    job.kind === 'web'
      ? await deps.db.select({ until: automations.leaseUntil }).from(automations).where(eq(automations.id, job.automationId))
      : await deps.db.select({ until: connections.watchLeaseUntil }).from(connections).where(eq(connections.id, job.connectionId));
  let released = false;
  const release = async () => {
    if (released || !held?.until) return;
    released = true;
    if (job.kind === 'web') await deps.db.update(automations).set({ leaseUntil: null }).where(and(eq(automations.id, job.automationId), eq(automations.leaseUntil, held.until)));
    else await deps.db.update(connections).set({ watchLeaseUntil: null }).where(and(eq(connections.id, job.connectionId), eq(connections.watchLeaseUntil, held.until)));
  };
  try {
    if (job.kind === 'web') {
      const watcher = watchers.find((w) => w.trigger === 'web');
      const [automation] = await deps.db.select().from(automations).where(and(eq(automations.id, job.automationId), eq(automations.userId, job.userId), onWhere));
      if (!watcher || watcher.trigger !== 'web' || !automation) return;
      let checked: CheckResult;
      try {
        checked = await watcher.check(deps, { automation });
      } catch (e) {
        if (!(e instanceof NeedsComputer)) throw e;
        // 임대를 먼저 놓는다: computer 큐가 곧바로 집으면 도는 확인으로 보고 버린다.
        await release();
        await deps.queues.computerQueue.enqueueWatch(automation.id, automation.userId);
        return;
      }
      await commitCheck(deps, [automation], checked);
      return;
    }
    const watcher = watchers.find((w) => w.trigger === job.trigger);
    const [connection] = await deps.db.select().from(connections).where(and(eq(connections.id, job.connectionId), eq(connections.userId, job.userId), eq(connections.status, 'connected')));
    if (!watcher || watcher.trigger === 'web' || !connection) return;
    const list = automationsOn ? await deps.db.select().from(automations).where(and(eq(automations.userId, job.userId), eq(triggerType, job.trigger), onWhere)) : [];
    // 먼저 말하기는 자동화가 없어도 새 메일을 본다(명세 22 §4).
    const proactive = job.trigger === 'mail' && !!connection.proactiveSince;
    if ((list.length === 0 && !proactive) || !(job.trigger === 'mail' ? connection.mailOn : connection.calendarOn)) return;
    await commitCheck(deps, list, await watcher.check(deps, { connection: connection as ConnectionRow, automations: list }));
  } finally {
    await release();
  }
}

/** 30일 지난 신호·셈과 오래전에 지운 자동화를 치운다. */
async function retire(deps: FeatureDeps): Promise<void> {
  const now = deps.now().getTime();
  await deps.db.delete(automationEvents).where(and(ne(automationEvents.status, 'new'), lt(automationEvents.createdAt, new Date(now - EVENT_KEEP_MS))));
  await deps.db.delete(automationUsage).where(lt(automationUsage.day, new Date(now - EVENT_KEEP_MS).toISOString().slice(0, 10)));
  await deps.db.delete(automations).where(
    and(
      lt(automations.deletedAt, new Date(now - DELETED_KEEP_MS)),
      notExists(deps.db.select({ x: sql`1` }).from(scheduleRuns).where(and(eq(scheduleRuns.automationId, automations.id), inArray(scheduleRuns.status, UNFINISHED_RUNS)))),
    ),
  );
}

/** 기능을 끈 배포: 만들기·확인을 하지 않고, 안 끝난 자동화 실행과 작업을 닫는다(명세 11 §14 되돌리기). */
async function shutOff(deps: FeatureDeps): Promise<void> {
  const open = await deps.db.selectDistinct({ id: scheduleRuns.automationId }).from(scheduleRuns).where(and(isNotNull(scheduleRuns.automationId), inArray(scheduleRuns.status, UNFINISHED_RUNS)));
  for (const { id } of open) await deps.db.transaction((tx) => cancelAutomationRunsTx(tx, id!, deps.now(), { running: true }));
  if (open.length > 0) await closeDroppedRuns(deps);
}

export async function sweepAutomations(deps: FeatureDeps, o: { enabled: boolean; watchers: readonly Watcher[] }): Promise<void> {
  if (!o.enabled) return shutOff(deps);
  await retire(deps);
  await applySwitches(deps);
  await startClosing(deps);
  await claimCycles(deps);
  for (const w of o.watchers) {
    if (w.trigger === 'web') await claimWeb(deps);
    else await claimConnections(deps, w.trigger);
  }
  await redispatch(deps, new Date(deps.now().getTime() - REDISPATCH_AFTER_MS));
  await endDue(deps);
  await closeDroppedRuns(deps);
}
