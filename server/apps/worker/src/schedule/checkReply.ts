// 답장 확인(schedule.check_reply)(#484, 명세 06 §4). 읽는 모델이 낸 정해진 꼴(메일 번호, 확인 날짜)로 예약을 만들고,
// 때가 되면 모델 없이 그 대화의 새 답장을 찾는다. 메일 글·주소는 로그에 남기지 않는다.
import { isOff, proactiveOf } from '@pickle/core/base/proactive.js';
import { and, eq } from 'drizzle-orm';
import { connections, schedules } from '@pickle/db';
import { jsonReply } from '@pickle/agent';
import { postMessage, SCHEDULE_LIMITS } from '@pickle/events';
import { ConnectionClosed } from '@pickle/core/connect/google.js';
import type { CheckableMail, MailSummary } from '../connect/mail.js';
import { isSensitiveMail } from '@pickle/core/connect/mask.js';
import { DATE, mailLabel, reserve, today } from '../connect/replyCheck.js';
import { openMailSource } from '../connect/sources.js';
import type { FeatureDeps, WorkerFeature } from '@pickle/core/base/feature.js';
import { endSchedule, finishRun, startRun } from '@pickle/core/schedule/runs.js';

export const REPLY_HINT = [
  '찾은 메일 가운데 사용자가 답장을 기다리는 것(사용자가 보내고 답이 아직 없는 것, 상대가 나중에 알려 주겠다고 한 것)이 있으면 답 맨 끝 줄에 다음 꼴을 하나만 덧붙인다. 없으면 덧붙이지 않는다.',
  '[답장확인] {"mail": 찾은 것의 번호, "date": "확인할 날짜 YYYY-MM-DD"}',
  '날짜는 오늘부터 13일 안이고, 따로 정할 까닭이 없으면 내일이다.',
].join('\n');

export const REPLIED_TEXT = '답장이 왔어요.';
export const REPLIED_PUSH_TITLE = '답장이 왔어요';
export const NO_REPLY_TEXT = '아직 답장이 없어요.';
export const NO_REPLY_PUSH_TITLE = '아직 답장이 없어요';
const MARK = /\[답장\s*확인\]\s*(\{[^{}]*\})?[^\n]*/g;
const DAY = 24 * 60 * 60_000;
const THREAD_LIMIT = 50;

export interface ReplyMark {
  mail: number;
  date: string;
}

/** 읽는 모델의 답에서 정해진 꼴을 떼어 낸다. 꼴이 틀려도 보이는 글에는 남기지 않는다. */
export function takeReplyMark(text: string): { text: string; mark: ReplyMark | null } {
  let mark: ReplyMark | null = null;
  const shown = text.replace(MARK, (_, json: string | undefined) => {
    const v = json ? jsonReply(json) : null;
    if (!mark && v && Number.isInteger(v.mail) && typeof v.date === 'string' && DATE.test(v.date)) mark = { mail: v.mail as number, date: v.date };
    return '';
  });
  return { text: shown.trim(), mark };
}

export type { CheckableMail };

export interface ReplyCheckRequest {
  userId: string;
  mark: ReplyMark;
  /** 읽는 모델에 번호를 붙여 보인 순서. */
  mails: CheckableMail[];
  timeZone: string;
  /** 이 뒤에 온 것만 답장이다. */
  since: Date;
}

/** 답장 확인을 잡고 알린다. 한도를 넘었거나, 지웠던 대상이거나, 값이 맞지 않으면 아무것도 하지 않는다. */
export async function planReplyCheck(deps: FeatureDeps, o: ReplyCheckRequest): Promise<void> {
  const mail = o.mails[o.mark.mail - 1];
  if (!mail?.threadKey || isSensitiveMail(mail)) return;
  const ahead = (Date.parse(`${o.mark.date}T00:00:00Z`) - today(deps.now(), o.timeZone)) / DAY;
  if (!(ahead >= 0 && ahead < SCHEDULE_LIMITS.pickleLifeDays)) return;
  await reserve(deps, { userId: o.userId, connectionId: mail.connectionId, thread: mail.threadKey, label: mailLabel(mail), date: o.mark.date, timeZone: o.timeZone, since: o.since });
}

interface ReplyTarget {
  /** 꺼 둔 동안 사용자가 직접 다시 시작했다. */
  kept?: boolean;
  connectionId: string;
  thread: string;
  since: string;
}

const addressOf = (from: string) => (/<([^<>]*)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();

async function connectionOf(deps: FeatureDeps, userId: string, id: string) {
  const [row] = await deps.db.select({ status: connections.status, mailOn: connections.mailOn, email: connections.accountEmail }).from(connections).where(and(eq(connections.id, id), eq(connections.userId, userId)));
  return row ?? null;
}

/** 내가 보낸 것을 뺀 새 답장 가운데 가장 나중 것. */
async function newReply(deps: FeatureDeps, userId: string, target: ReplyTarget, myEmail: string): Promise<MailSummary | null> {
  const since = new Date(target.since);
  const source = await openMailSource(deps, { userId, connectionId: target.connectionId, context: '답장 확인' });
  try {
    const ids = await source.list({ box: 'inbox', thread: target.thread, since, limit: THREAD_LIMIT });
    const found = (await source.summaries(ids)).filter((m) => !m.fromMe && m.date > since && addressOf(m.from) !== myEmail.toLowerCase());
    return found.sort((a, b) => b.date.getTime() - a.date.getTime())[0] ?? null;
  } finally {
    await source.close();
  }
}

async function runCheckReply(deps: FeatureDeps, runId: string): Promise<void> {
  const found = await startRun(deps, runId);
  if (!found) return;
  const { userId, id: scheduleId } = found.schedule;
  const target = found.schedule.target as unknown as ReplyTarget;
  try {
    // 줄에 선 뒤에 껐을 수 있다(명세 22 §9).
    if (!target.kept && isOff(await proactiveOf(deps.db, userId), 'reply_check')) {
      await finishRun(deps, runId, 'cancelled');
      return;
    }
    const connection = await connectionOf(deps, userId, target.connectionId);
    if (!connection || connection.status !== 'connected' || !connection.mailOn) {
      await finishRun(deps, runId, 'skipped');
      return;
    }
    const reply = await newReply(deps, userId, target, connection.email);
    // 읽는 동안 지웠거나 끊었으면 알리지 않는다.
    const still = reply ? await connectionOf(deps, userId, target.connectionId) : null;
    const [live] = await deps.db.select({ deletedAt: schedules.deletedAt, state: schedules.state }).from(schedules).where(eq(schedules.id, scheduleId));
    if (reply && still?.status === 'connected' && live && !live.deletedAt && live.state !== 'paused') {
      const { created } = await postMessage(deps.db, deps.redis, {
        userId,
        role: 'pickle',
        kind: 'text',
        body: { text: `${REPLIED_TEXT}\n${mailLabel(reply)}`, external: true },
        clientId: `schedule-run:${runId}`,
      });
      if (created) await deps.push.sendNotice?.(userId, { type: 'schedule', scheduleId, title: REPLIED_PUSH_TITLE });
      await endSchedule(deps, scheduleId);
    } else if (!reply && live && !live.deletedAt && live.state !== 'paused') {
      // 첫 확인에 답장이 없으면 한 번만 알린다. 그 뒤의 확인은 말이 없다(명세 22 §6).
      const { created } = await postMessage(deps.db, deps.redis, {
        userId,
        role: 'pickle',
        kind: 'text',
        body: { text: `${NO_REPLY_TEXT}\n${found.schedule.instruction}`, external: true },
        clientId: `schedule-noreply:${scheduleId}`,
      });
      if (created) await deps.push.sendNotice?.(userId, { type: 'schedule', scheduleId, title: NO_REPLY_PUSH_TITLE });
    }
    await finishRun(deps, runId, 'succeeded');
  } catch (e) {
    // 접근이 꺼졌거나 다시 연결이 필요한 것은 실패로 세지 않고 다음 회차에 본다.
    const closed = e instanceof ConnectionClosed && e.reason !== 'error';
    console.warn('[worker] 답장 확인 실패', { error: (e as Error).name, ...(e instanceof ConnectionClosed ? { reason: e.reason } : {}) });
    await finishRun(deps, runId, closed ? 'skipped' : 'failed');
  }
}

export const checkReplyFeature: WorkerFeature = {
  name: 'schedule-check-reply',
  scheduleJobs: { check_reply: (deps, job) => runCheckReply(deps, job.runId) },
};
