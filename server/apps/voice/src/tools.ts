// 통화 차례의 도구(명세 07 §6). 통화에는 허용 목록에 있는 것만 있다.
import { FIND_PHONEBOOK, SHOW_PHONE_NUMBER } from '@pickle/agent';
import { and, eq, inArray } from 'drizzle-orm';
import { tool, type ToolSet } from 'ai';
import type { Redis } from 'ioredis';
import { OPEN_SCREEN, ASK_PERMISSION, COMPUTER_TOOL_NAMES, obj, REQUEST_ACCESS, REQUEST_CARD, REQUEST_SECRET } from '@pickle/agent';
import { phoneCalls, tasks, type Db } from '@pickle/db';
import { publishEvent } from '@pickle/events';
import { interruptTask, type ResumeQueue } from '@pickle/core/task/interrupt.js';
import { TRAVEL_TOOLS } from '@pickle/core/travel/feature.js';
import { ACTIVE_STATUSES } from '@pickle/core/task/taskState.js';

export const PHONE_CALL_TOOL = 'phone_call';
export const STOP_CALL_TASK = 'stop_call_task';
export const HANG_UP = 'hang_up';

/** 컴퓨터 작업을 시작하는 도구. 부르면 차례에서 돌리지 않고 작업에 넘긴다. */
export const CALL_TASK_TOOLS: readonly string[] = [...COMPUTER_TOOL_NAMES, ASK_PERMISSION, REQUEST_ACCESS, REQUEST_CARD, REQUEST_SECRET];

/** 통화에 있는 도구의 전부. 새로 생기는 도구는 여기에 더하기 전에는 통화에 없다. */
export const CALL_ALLOWED_TOOLS: readonly string[] = [...CALL_TASK_TOOLS, PHONE_CALL_TOOL, STOP_CALL_TASK, HANG_UP, OPEN_SCREEN, FIND_PHONEBOOK, SHOW_PHONE_NUMBER, ...TRAVEL_TOOLS];

/** 결과를 모델이 읽고 이어서 말하는 도구. */
export const CALL_READ_TOOLS: readonly string[] = [FIND_PHONEBOOK, ...TRAVEL_TOOLS];

export const allowedInCall = (tools: ToolSet): ToolSet => Object.fromEntries(Object.entries(tools).filter(([name]) => CALL_ALLOWED_TOOLS.includes(name)));

export function callControlToolSet(): ToolSet {
  return {
    [STOP_CALL_TASK]: tool({
      description: '이 통화에서 맡긴 작업과 아직 걸지 않은 전화를 거둔다. 사용자가 그만두라고 할 때만 부른다.',
      inputSchema: obj({}, []),
    }),
    [HANG_UP]: tool({
      description: '통화를 끊는다. 사용자가 끊자고 하거나 인사로 통화를 마칠 때만 부른다.',
      inputSchema: obj({}, []),
    }),
  };
}

/** 거둔 것의 수. 작업에 전하는 말은 [text] 다. */
export async function stopCallTasks(
  deps: { db: Db; redis: Redis; computerQueue?: ResumeQueue; now: () => Date },
  o: { userId: string; callId: string; text: string; messageId: string },
): Promise<number> {
  const { db, redis } = deps;
  const mine = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.userId, o.userId), eq(tasks.fromCallId, o.callId), inArray(tasks.status, [...ACTIVE_STATUSES])));
  let stopped = 0;
  for (const t of mine) {
    if (await interruptTask(deps, { userId: o.userId, taskId: t.id, kind: 'cancel', text: o.text, messageId: o.messageId })) stopped += 1;
  }
  const phones = await db
    .update(phoneCalls)
    .set({ status: 'cancelled', endedAt: deps.now() })
    .where(and(eq(phoneCalls.userId, o.userId), eq(phoneCalls.fromCallId, o.callId), inArray(phoneCalls.status, ['awaiting_approval', 'scheduled', 'queued'])))
    .returning({ id: phoneCalls.id });
  for (const p of phones) await publishEvent(db, redis, o.userId, 'phone.changed', { phoneCallId: p.id, status: 'cancelled' });
  return stopped + phones.length;
}
