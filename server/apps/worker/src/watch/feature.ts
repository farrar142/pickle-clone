// 웹 지켜보기의 worker 모듈. `PAGE_FETCHER_URL` 이 없으면 확인하는 쪽이 없어 지켜보기를 만들지 않는다(명세 11 §16).
import { DEFAULT_PROVIDER } from '@pickle/agent';
import { publishEvent, usageNow, usageStanding } from '@pickle/events';
import { automationEvents, users } from '@pickle/db';
import { DEFAULT_TIME_ZONE, instantOf, wallTime } from '@pickle/protocol';
import { eq } from 'drizzle-orm';
import { launcherUrlOf } from '@pickle/core/base/config.js';
import { pageReader } from './computerReader.js';
import { automationMarks } from '@pickle/core/base/automationMarks.js';
import { takeUsage } from '../automation/usage.js';
import type { WorkerFeature } from '@pickle/core/base/feature.js';
import { notifySchedule } from '@pickle/core/schedule/runs.js';
import { pageFetcherOf } from './pageFetcher.js';
import { webWatcher, type WatcherOptions } from './watcher.js';

/** 값 뽑기의 사람당 하루 호출(명세 11 §6). 다리(`bridge`)를 쓰는 계정은 더 많다. */
export const EXTRACTS_PER_DAY = { owner: 200, invited: 60 };
const DAY = 24 * 60 * 60_000;

export const EXTRACT_LIMIT_TEXT = '오늘 페이지를 읽을 수 있는 횟수를 다 써서 지켜보기를 내일까지 쉬어요';

export const takeExtract: WatcherOptions['takeExtract'] = async (deps, automation) => {
  const { userId } = automation;
  const owner = (deps.router.providerFor?.(userId) ?? DEFAULT_PROVIDER) === 'bridge';
  const now = deps.now();
  // 하루 사용량이 소진이면 모델이 필요한 판정은 건너뜀으로 적는다(명세 21 §3). 비교 기준은 그대로라 초기화 뒤의 첫 확인이 그 사이의 변화를 알린다.
  if ((await usageStanding(deps.db, userId, now)) !== 'ok') {
    const { resetAt, period } = await usageNow(deps.db, userId, now);
    // 창마다 한 줄. 티켓으로 일찍 풀려도 이어 보도록 다시 볼 때는 한 시간을 넘기지 않는다.
    const [skipped] = await deps.db
      .insert(automationEvents)
      .values({ automationId: automation.id, dedupeKey: `limit:${resetAt.toISOString()}`, summary: automation.instruction, status: 'skipped', createdAt: now })
      .onConflictDoNothing()
      .returning({ id: automationEvents.id });
    if (skipped) await publishEvent(deps.db, deps.redis, userId, 'schedule.updated', { scheduleId: automation.id });
    return { ok: false, resumeAt: new Date(Math.min(resetAt.getTime(), now.getTime() + 60 * 60_000)) };
  }
  if (await takeUsage(deps.db, { userId, automationId: null, kind: 'extract', max: owner ? EXTRACTS_PER_DAY.owner : EXTRACTS_PER_DAY.invited, now })) return { ok: true };
  const [user] = await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
  const timezone = user?.timezone ?? DEFAULT_TIME_ZONE;
  const today = Math.floor(wallTime(now, timezone).getTime() / DAY) * DAY;
  // 사람마다 하루 한 번만 알린다.
  const clientId = `automation-extract-limit:${userId}:${new Date(today).toISOString().slice(0, 10)}`;
  await notifySchedule(deps, { userId, scheduleId: automation.id, clientId, text: EXTRACT_LIMIT_TEXT, marks: automationMarks(automation) });
  return { ok: false, resumeAt: instantOf(new Date(today + DAY), timezone) };
};

export function webWatchFeature(env: NodeJS.ProcessEnv): WorkerFeature {
  const fetcher = pageFetcherOf(env);
  // 작업 컴퓨터가 없는 배포는 글만 받아 지켜본다.
  const reader = launcherUrlOf(env) ? { reader: pageReader } : {};
  return { name: 'webWatch', watchers: fetcher ? [webWatcher({ fetcher, takeExtract, ...reader })] : [] };
}
