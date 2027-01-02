// 폰을 울리는 모든 길이 보내기 직전에 지나는 관문(명세 11 §11). `createPush` 가 발송기를 이것으로 감싼다.
// 작업 → 실행 → 자동화를 따라가 조용한 시간이면 보내지 않고 `held_notices` 에 적는다. 먼저 말하기의 제안·마감 알림·답장 확인(명세 22 §9)도 모은다.
// 그 밖의 것은 그대로 보낸다.
import { isSuspended } from '@pickle/events';
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { automations, heldNotices, scheduleRuns, schedules, tasks, users, type Db } from '@pickle/db';
import type { PushSender } from './push.js';
import { isQuiet, ringsAtNight } from './quiet.js';

type Held = { userId: string; kind: 'event' | 'run' | 'request' | 'suggestion' | 'proactive'; refId: string };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function gatedPush(db: Db, inner: PushSender, now: () => Date = () => new Date()): Required<PushSender> {
  /** 밤에 모을 것이면 적고 true. 판정에 실패하면 알림을 잃지 않게 보낸다. */
  const hold = async (find: () => Promise<Held | Held[] | null>): Promise<boolean> => {
    try {
      const held = await find();
      if (!held) return false;
      await db.insert(heldNotices).values([held].flat().map((h) => ({ ...h, createdAt: now() }))).onConflictDoNothing();
      return true;
    } catch (e) {
      console.warn('[worker] 알림 관문 판정 실패', { error: (e as Error).name });
      return false;
    }
  };

  const quietNow = async (userId: string): Promise<boolean> => {
    const [u] = await db.select({ timezone: users.timezone, quietOn: users.quietOn, quietFrom: users.quietFrom, quietTo: users.quietTo }).from(users).where(eq(users.id, userId));
    return !!u && isQuiet(now(), u.timezone, u);
  };

  const quietFor = async (a: { userId: string; trigger: unknown; options: unknown }): Promise<boolean> => !ringsAtNight(a) && quietNow(a.userId);

  /** 작업을 낳은 자동화 실행. 자동화의 것이 아니면 undefined. */
  const automationOfTask = async (userId: string, taskId: string) => {
    const [row] = await db
      .select({ userId: automations.userId, trigger: automations.trigger, options: automations.options, runId: scheduleRuns.id, notifyTaskDone: users.notifyTaskDone })
      .from(tasks)
      .innerJoin(scheduleRuns, eq(scheduleRuns.id, tasks.scheduleRunId))
      .innerJoin(automations, eq(automations.id, scheduleRuns.automationId))
      .innerJoin(users, eq(users.id, automations.userId))
      .where(and(eq(tasks.id, taskId), eq(automations.userId, userId)));
    return row;
  };

  const gated: Required<PushSender> = {
    async sendTaskDone(p) {
      const held = await hold(async () => {
        const a = await automationOfTask(p.userId, p.taskId);
        // 작업 끝 알림을 끈 사람에게는 모음에도 넣지 않는다.
        return a && a.notifyTaskDone && (await quietFor(a)) ? { userId: p.userId, kind: 'run', refId: a.runId } : null;
      });
      if (!held) await inner.sendTaskDone(p);
    },
    async sendPermissionRequest(p) {
      const held = await hold(async () => {
        const a = await automationOfTask(p.userId, p.taskId);
        return a && (await quietFor(a)) ? { userId: p.userId, kind: 'request', refId: p.requestId } : null;
      });
      if (!held) await inner.sendPermissionRequest(p);
    },
    async sendPeer(p) {
      await inner.sendPeer?.(p);
    },
    async progress(data, opts) {
      // 조용한 시간의 자동화 작업은 띄우지 않고 모으지도 않는다. 이미 띄운 것을 끝내는 것은 보낸다.
      if (!data.ended) {
        const a = await automationOfTask(data.userId, data.taskId);
        if (a && (await quietFor(a))) return false;
      }
      return (await inner.progress?.(data, opts)) ?? false;
    },
    async sendNotice(userId, data, opts) {
      // 브리핑·연결·통화는 자동화의 것이 아니다. `schedule` 은 `scheduleId` 가 자동화 id 면 자동화의 것이다.
      const held = await hold(async () => {
        if (data.type === 'suggestion') {
          const refs = data.refs?.split(',').filter((r) => UUID.test(r)) ?? [];
          return (await quietNow(userId)) ? (refs.length ? refs : [randomUUID()]).map((refId) => ({ userId, kind: 'suggestion', refId })) : null;
        }
        if (data.type !== 'schedule' || !UUID.test(data.scheduleId)) return null;
        const [a] = await db
          .select({ userId: automations.userId, trigger: automations.trigger, options: automations.options })
          .from(automations)
          .where(and(eq(automations.id, data.scheduleId), eq(automations.userId, userId)));
        if (a) return (await quietFor(a)) ? { userId, kind: 'event', refId: randomUUID() } : null;
        const [s] = await db.select({ target: schedules.target }).from(schedules).where(and(eq(schedules.id, data.scheduleId), eq(schedules.userId, userId)));
        const origin = (s?.target as { origin?: string } | null)?.origin;
        return (origin === 'deadline' || origin === 'reply_check') && (await quietNow(userId)) ? { userId, kind: 'proactive', refId: data.scheduleId } : null;
      });
      if (!held) await inner.sendNotice?.(userId, data, opts);
    },
  };

  // 정지한 계정에는 어떤 알림도 보내지 않는다(명세 21 §16.22).
  return {
    sendTaskDone: async (p) => void ((await isSuspended(db, p.userId)) || (await gated.sendTaskDone(p))),
    sendPermissionRequest: async (p) => void ((await isSuspended(db, p.userId)) || (await gated.sendPermissionRequest(p))),
    sendPeer: async (p) => void ((await isSuspended(db, p.userId)) || (await gated.sendPeer(p))),
    progress: async (data, opts) => !(await isSuspended(db, data.userId)) && (await gated.progress(data, opts)),
    sendNotice: async (userId, data, opts) => void ((await isSuspended(db, userId)) || (await gated.sendNotice(userId, data, opts))),
  };
}
