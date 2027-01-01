// 정한 때의 전화(명세 07 §8, 14 §6.5): 부탁에는 예약만 만들고, 때가 되면 확인 카드를 올린다. 거는 길은 카드의 버튼뿐이다.
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { scheduleRuns, schedules, users } from '@pickle/db';
import { createSchedule, INSTRUCTION_MAX, postMessage, ScheduleError, shownOf } from '@pickle/events';
import { DEFAULT_TIME_ZONE, isPhoneNight, parseScheduleRule, type ScheduleRule } from '@pickle/protocol';
import type { ChatToolContext, FeatureDeps } from '../base/feature.js';
import { deliverableRun, finishRun, heartbeatRun, notifySchedule, startRun } from '../schedule/runs.js';
import { ruleText, whenText } from '../schedule/tools.js';
import { forgetCall, storedCallOf, unusableCallText, type StoredCall } from '../schedule/storedCall.js';

export const WHEN_ERROR = 'when 이 맞지 않아 아무것도 하지 않았다. every(once·daily·weekly·monthly)와 time(HH:MM), once 는 date, weekly 는 weekday, monthly 는 day 를 준다. 시각이 없으면 지어내지 말고 사용자에게 묻는다.';
const PAST_TEXT = '지난 시각이라 예약하지 않았어요. 언제 걸지 다시 말해 주세요.';
const FULL_TEXT = '예약이 가득 차서 걸 때를 잡지 못했어요. 필요 없는 예약을 지우고 다시 부탁해 주세요.';
const SAME_TEXT = '이미 예약해 둔 전화예요.';

/** 실행을 이만큼 못 끝내면 다시 잡고, [GIVE_UP_MS] 가 지나면 실패로 끝낸다. */
const STALL_MS = 60_000;
const GIVE_UP_MS = 60 * 60_000;

/** 도구 입력의 `when`. 없으면 undefined(지금 건다), 꼴이 어긋나면 null. */
export function whenOf(input: unknown): ScheduleRule | null | undefined {
  const raw = (input as { when?: unknown } | null)?.when;
  if (raw === undefined || raw === null) return undefined;
  const rule = parseScheduleRule(raw);
  if (rule?.every === 'daily' || rule?.every === 'weekly') delete rule.include;
  return rule;
}

/** 전화를 예약하고 채팅에 남길 글을 돌려준다. [post] 는 통화가 아닐 때 참이다(통화의 말풍선은 음성 에이전트가 저장한다). */
export async function scheduleCall(
  deps: FeatureDeps,
  ctx: ChatToolContext,
  o: { rule: ScheduleRule; label: string; purpose: string; call: Omit<StoredCall, 'said'>; button: string; post: boolean },
): Promise<string> {
  const title = `${o.label}에 전화`;
  const said = `${title} — ${o.purpose}`.slice(0, INSTRUCTION_MAX);
  const say = async (text: string, clientId = `turn:${ctx.messageId}`, scheduleId?: string, shown?: string): Promise<string> => {
    if (o.post) await postMessage(deps.db, deps.redis, { userId: ctx.userId, role: 'pickle', kind: 'text', body: { text, ...(scheduleId ? { scheduleId, ...(shown ? { shown } : {}) } : {}) }, clientId });
    return text;
  };
  const [same] = await deps.db
    .select({ id: schedules.id })
    .from(schedules)
    .where(
      and(
        eq(schedules.userId, ctx.userId),
        eq(schedules.state, 'on'),
        isNull(schedules.deletedAt),
        eq(schedules.instruction, said),
        sql`${schedules.rule} = ${JSON.stringify(o.rule)}::jsonb`,
        sql`${schedules.target}->'call'->'values' = ${JSON.stringify(o.call.values)}::jsonb`,
      ),
    )
    .limit(1);
  if (same) return say(SAME_TEXT);
  try {
    const { schedule } = await createSchedule(
      deps.db,
      deps.redis,
      { userId: ctx.userId, kind: 'task', madeBy: 'user', title, instruction: said, rule: o.rule, target: { call: { ...o.call, said } }, ...ctx.marks },
      deps.now(),
    );
    const [user] = await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, ctx.userId)).limit(1);
    const night = !o.call.practice && isPhoneNight(schedule.nextAt!) ? '. 밤 시각이라 그때는 「아침 8시에 걸기」와 「지금 걸기」 중에 골라요' : '';
    const text = `예약했어요: ${title} · ${ruleText(o.rule)} · 다음 ${whenText(schedule.nextAt!, user?.timezone ?? DEFAULT_TIME_ZONE)}. 때가 되면 전화 카드를 올릴게요. 「${o.button}」를 눌러야 걸어요${night}`;
    return say(text, `schedule:${schedule.id}`, schedule.id, shownOf(schedule));
  } catch (e) {
    if (e instanceof ScheduleError && (e.code === 'past' || e.code === 'limit')) return say(e.code === 'past' ? PAST_TEXT : FULL_TEXT);
    throw e;
  }
}

/** 때가 된 전화 예약의 카드를 올린다. [fire] 는 채팅에 남길 말을 돌려준다. */
export async function fireScheduledCalls(deps: FeatureDeps, fire: (userId: string, call: StoredCall, since: Date) => Promise<string>, pushTitle: (call: StoredCall) => string): Promise<void> {
  const rows = await deps.db
    .select({ id: scheduleRuns.id, status: scheduleRuns.status, heartbeatAt: scheduleRuns.heartbeatAt })
    .from(scheduleRuns)
    .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .where(and(inArray(scheduleRuns.status, ['queued', 'running']), isNull(scheduleRuns.taskId), sql`${schedules.target} -> 'call' IS NOT NULL`));
  for (const row of rows) {
    if (row.status === 'running' && deps.now().getTime() - (row.heartbeatAt?.getTime() ?? 0) <= STALL_MS) continue;
    const found = row.status === 'queued' ? await startRun(deps, row.id) : await deliverableRun(deps, row.id);
    if (!found) continue;
    const { run, schedule } = found;
    const call = storedCallOf(schedule);
    const tell = (text: string, title?: string) => notifySchedule(deps, { userId: schedule.userId, scheduleId: schedule.id, clientId: `schedule-call:${run.id}`, text, pushTitle: title, marks: schedule });
    try {
      // 잡힌 뒤에 앱에서 지시를 고쳤다.
      if (!call) {
        await tell(unusableCallText(schedule.title));
        await finishRun(deps, run.id, 'failed');
        continue;
      }
      await heartbeatRun(deps, run.id);
      await tell(`「${schedule.title}」 전화 때가 됐어요. ${await fire(schedule.userId, call, run.startedAt ?? deps.now())}`, pushTitle(call));
      await finishRun(deps, run.id, 'succeeded');
      if (parseScheduleRule(schedule.rule)?.every === 'once') await forgetCall(deps.db, schedule.id);
    } catch (e) {
      console.warn('[worker] 정한 때의 전화 카드를 올리지 못함', { runId: run.id, error: e instanceof Error ? e.name : 'unknown' });
      if (deps.now().getTime() - (run.startedAt?.getTime() ?? 0) <= GIVE_UP_MS) continue;
      await tell(`전화 카드를 올리지 못했어요: 「${schedule.title}」`);
      await finishRun(deps, run.id, 'failed');
    }
  }
}
