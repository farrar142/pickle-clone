import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { AUTONOMY_NOTICES, autonomyName, DROP_WAITING, isBlanketDelegation, parseDropInput, parseLevelInput, parseRuleInput, PERMISSION_RULE_LIMIT, SET_AUTONOMY_LEVEL, SET_PERMISSION_RULE, type AgentCall } from '@pickle/agent';
import { cards, permissionRequests, permissionRules, tasks, users, type Db } from '@pickle/db';
import { announcePermissionAnswer, applyPermissionAnswerTx, changeAutonomyTx, patchCardTx, postMessageTx, publishEnvelope } from '@pickle/events';
import { clipAnswer } from './chatAnswer.js';
import type { WaitingPermission } from './promptState.js';
import { transitionTask } from './taskState.js';

export interface SettingResult {
  call: AgentCall;
  ok: boolean;
  text: string;
  /** 이 호출이 알림 말풍선을 냈다. 같은 응답에서 도구 앞에 한 말은 내지 않는다. */
  noticed?: boolean;
  /** 알림 말풍선이 이 말의 답 전부다(다른 부탁·질문이 없다). */
  answersAll?: boolean;
  /** `drop_waiting` 이 닫은 작업. */
  dropped?: { taskId: string; task: string };
}

export const listRules = (db: Pick<Db, 'select'>, userId: string): Promise<Array<{ no: number; text: string }>> =>
  db.select({ no: permissionRules.no, text: permissionRules.text }).from(permissionRules).where(eq(permissionRules.userId, userId)).orderBy(asc(permissionRules.no));

/** 번호는 사용자별 `max(no)+1`. 사용자 행을 잠가 동시 추가가 같은 번호·20개 초과를 만들지 않는다. 같은 글은 새로 만들지 않는다. */
export async function addRule(db: Db, userId: string, text: string): Promise<'ok' | 'full'> {
  return db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
    const rules = await listRules(tx, userId);
    if (rules.some((r) => r.text === text)) return 'ok';
    if (rules.length >= PERMISSION_RULE_LIMIT) return 'full';
    await tx.insert(permissionRules).values({ userId, no: (rules.at(-1)?.no ?? 0) + 1, text });
    return 'ok';
  });
}

export interface SettingContext {
  db: Db;
  redis: Redis;
  userId: string;
  /** 이 차례의 사용자 말풍선. 알림 말풍선의 중복 방지 키다. */
  messageId: string;
  /** 이 차례의 가장 최근 사용자 말. `quote` 는 여기의 부분 문자열이어야 한다. */
  userText: string;
  /** 모델이 「대기 n」 으로 본 요청들(순서대로). 판정을 마친 말에는 넘기지 않아 `drop_waiting` 을 실행하지 않는다. */
  waiting?: WaitingPermission[];
}

/**
 * 새 부탁이 대신한 일을 닫는다: 요청을 채팅 답(선택지 없음)으로 닫아 뒤늦은 버튼 답을 받지 않고,
 * 작업은 모델을 다시 부르지 않고 「그만뒀어요」로 끝낸다. 그 사이 답이 확정됐으면 false.
 */
async function dropWaiting(c: SettingContext, w: WaitingPermission): Promise<boolean> {
  const at = new Date();
  const envs = await c.db.transaction(async (tx) => {
    const [r] = await tx.select().from(permissionRequests).where(and(eq(permissionRequests.id, w.requestId), eq(permissionRequests.userId, c.userId))).for('update').limit(1);
    if (r?.status !== 'open') return null;
    const [task] = await tx.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, r.taskId)).limit(1);
    if (task?.status !== 'awaiting_permission') return null;
    const out = await applyPermissionAnswerTx(tx, { userId: c.userId, requestId: r.id, taskId: r.taskId, optionId: null, answerText: clipAnswer(c.userText), answeredBy: 'chat', superseded: true, at }, async () => null);
    await transitionTask(tx, r.taskId, 'succeeded', { finishedAt: at });
    const [card] = await tx.select({ id: cards.id }).from(cards).where(and(eq(cards.taskId, r.taskId), isNull(cards.requestId)));
    if (card) {
      const patched = await patchCardTx(tx, {
        userId: c.userId,
        cardId: card.id,
        ops: [
          { op: 'add', path: '/declined', value: true },
          { op: 'replace', path: '/status', value: 'succeeded' },
          { op: 'replace', path: '/finishedAt', value: at.toISOString() },
        ],
      });
      out.push(patched.env);
    }
    return out;
  });
  if (!envs) return false;
  await announcePermissionAnswer(c.redis, { userId: c.userId, taskId: w.taskId, requestId: w.requestId, envs });
  return true;
}

export const QUOTE_MISMATCH_TEXT = 'quote 가 사용자의 가장 최근 말에 없어 실행하지 않았다. 사용자가 분명히 말한 것만 저장한다.';

export const NOT_LASTING_TEXT = 'lasting 이 사용자의 가장 최근 말에 없어 저장하지 않았다. 다음 일에도 적용하라는 말일 때만 저장한다.';

export const DROP_REFUSED_TEXT = '이 말로는 기다리는 일의 카드를 닫지 않는다. 카드는 그대로 두고, 부탁한 일이 있으면 시작한다. 닫았다고 말하지 않는다.';

/** 수준 바꾸기 결과에 붙인다. 이 글은 넘겨받는 작업에도 실려, 작업이 「어디까지 알아서 하라는 뜻인지」 되묻지 않게 한다(#274). */
export const LEVEL_HANDLED_TEXT = '수준을 바꾸라는 말은 이것으로 처리가 끝났다. 그 뜻이나 범위를 되묻지 않는다. 기다리는 일의 카드는 그대로 둔다.';

export const NOTICE_SENT_TEXT = '알림 말풍선은 서버가 이미 냈다. 바꿨다는 말을 하지 않는다. 이 도구를 부르며 쓴 글은 사용자에게 보이지 않는다. 사용자의 말에 다른 부탁이나 질문이 있으면 그것에만 답하고, 없으면 아무 글도 쓰지 않는다';

/** 값·이벤트·알림 말풍선을 한 트랜잭션에 쓰고 커밋 뒤 발행한다. 이미 그 값이면 false. */
async function applyLevel(c: SettingContext, level: keyof typeof AUTONOMY_NOTICES): Promise<boolean> {
  const envs = await c.db.transaction(async (tx) => {
    const changed = await changeAutonomyTx(tx, c.userId, level);
    if (!changed) return [];
    const notice = await postMessageTx(tx, { userId: c.userId, role: 'pickle', kind: 'text', body: { text: AUTONOMY_NOTICES[level] }, clientId: `autonomy:${c.messageId}:${level}` });
    return [changed, ...(notice.env ? [notice.env] : [])];
  });
  for (const env of envs) await publishEnvelope(c.redis, c.userId, env);
  return envs.length > 0;
}

/** `set_*` 호출 하나를 실행한다. 실패는 던지지 않고 모델에 돌려줄 글로 낸다. */
export async function runSettingTool(c: SettingContext, call: AgentCall): Promise<SettingResult> {
  const fail = (text: string): SettingResult => ({ call, ok: false, text });
  if (call.name === SET_AUTONOMY_LEVEL) {
    const parsed = parseLevelInput(call.input);
    if (!parsed.ok) return fail(parsed.error);
    const { level, quote, otherRequest } = parsed.value;
    if (!c.userText.includes(quote)) return fail(QUOTE_MISMATCH_TEXT);
    const changed = await applyLevel(c, level);
    const result = { ok: true, level, name: autonomyName(level), ...(changed ? {} : { unchanged: true }) };
    return changed ? { call, ok: true, noticed: true, answersAll: !otherRequest, text: `${JSON.stringify(result)}\n${LEVEL_HANDLED_TEXT}\n${NOTICE_SENT_TEXT}` } : { call, ok: true, text: `${JSON.stringify(result)}\n${LEVEL_HANDLED_TEXT}` };
  }
  if (call.name === DROP_WAITING) {
    if (!c.waiting) return fail(DROP_REFUSED_TEXT);
    const parsed = parseDropInput(call.input);
    if (!parsed.ok) return fail(parsed.error);
    if (!c.userText.includes(parsed.value.quote)) return fail(QUOTE_MISMATCH_TEXT);
    const target = c.waiting[parsed.value.no - 1];
    if (!target) return fail('그 번호의 대기 중인 일이 없어 닫지 않았다.');
    return (await dropWaiting(c, target))
      ? { call, ok: true, text: `「${target.task}」의 ${target.input ? '입력' : '허락'} 카드를 닫았다. 그 일은 실행하지 않는다.`, dropped: { taskId: target.taskId, task: target.task } }
      : fail('그 일은 이미 답을 받아 닫지 못했다. 사용자에게 그렇게 알린다.');
  }
  if (call.name !== SET_PERMISSION_RULE) return fail(`알 수 없는 도구: ${call.name}`);
  const parsed = parseRuleInput(call.input);
  if (!parsed.ok) return fail(parsed.error);
  const input = parsed.value;
  if (!c.userText.includes(input.quote)) return fail(QUOTE_MISMATCH_TEXT);
  if (parsed.value.op === 'add' && !c.userText.includes(parsed.value.lasting)) return fail(NOT_LASTING_TEXT);
  // 대상 없는 「묻지 말고 해」는 예외가 아니라 자율 수준이다(#306).
  if (input.op === 'add' && isBlanketDelegation(input.text)) {
    const changed = await applyLevel(c, 'ask_when_needed');
    return { call, ok: true, ...(changed ? { noticed: true } : {}), text: `${JSON.stringify({ ok: true, level: 'ask_when_needed', ruleSaved: false })}\n${LEVEL_HANDLED_TEXT}${changed ? `\n${NOTICE_SENT_TEXT}` : ''}` };
  }
  if (input.op === 'add') {
    if ((await addRule(c.db, c.userId, input.text)) === 'full') return fail(`예외가 ${PERMISSION_RULE_LIMIT}개라 저장하지 않았다. 사용자에게 「예외가 가득 찼어요. 지울 것을 고르세요」라고 전한다.`);
  } else {
    await c.db.delete(permissionRules).where(and(eq(permissionRules.userId, c.userId), eq(permissionRules.no, input.no)));
  }
  return { call, ok: true, text: JSON.stringify({ ok: true, rules: await listRules(c.db, c.userId) }) };
}

/** 한 응답의 `set_*` 호출들을 차례로 실행한다. */
export async function runSettingTools(c: SettingContext, calls: AgentCall[]): Promise<SettingResult[]> {
  const out: SettingResult[] = [];
  for (const call of calls) out.push(await runSettingTool(c, call));
  return out;
}
