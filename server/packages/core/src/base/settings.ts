import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { AUTONOMY_NOTICES, autonomyName, isBlanketDelegation, parseLevelInput, parseRuleInput, PERMISSION_RULE_LIMIT, SET_AUTONOMY_LEVEL, SET_PERMISSION_RULE, parseSpeechInput, saysStyle, SET_SPEECH_STYLE, mergeLook, parseLookInput, saysLook, SET_PICKLE_LOOK, speechWord, type AgentCall } from '@pickle/agent';
import { permissionRules, pickles, users, type Db } from '@pickle/db';
import { changeAutonomyTx, postMessageTx, publishEnvelope, tellInviter, type InviteNoticeQueue } from '@pickle/events';
import { readLook, saveLook } from './look.js';
import { markColumns, NO_MARKS, type Marks } from './marks.js';

export interface SettingResult {
  call: AgentCall;
  ok: boolean;
  text: string;
  /** 이 호출이 알림 말풍선을 냈다. 같은 응답에서 도구 앞에 한 말은 내지 않는다. */
  noticed?: boolean;
  /** 알림 말풍선이 이 말의 답 전부다(다른 부탁·질문이 없다). */
  answersAll?: boolean;
}

/** 지금 쓰는 예외. 비밀번호를 다시 정해 멈춘 것은 뺀다(명세 09 §5). */
export const listRules = (db: Pick<Db, 'select'>, userId: string): Promise<Array<{ no: number; text: string }>> =>
  db.select({ no: permissionRules.no, text: permissionRules.text }).from(permissionRules).where(and(eq(permissionRules.userId, userId), isNull(permissionRules.pausedAt))).orderBy(asc(permissionRules.no));

/** 번호는 사용자별 `max(no)+1`. 사용자 행을 잠가 동시 추가가 같은 번호·20개 초과를 만들지 않는다. 같은 글은 새로 만들지 않는다. */
export async function addRule(db: Db, userId: string, text: string, marks: Marks = NO_MARKS): Promise<'ok' | 'full'> {
  return db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
    // 번호와 한도는 멈춘 것까지 센다.
    const rules = await tx.select().from(permissionRules).where(eq(permissionRules.userId, userId)).orderBy(asc(permissionRules.no));
    const same = rules.find((r) => r.text === text);
    if (same) {
      // 사용자가 같은 말을 다시 했으면 멈춘 것을 켠다. 표시는 이번 말의 것이다.
      if (same.pausedAt) await tx.update(permissionRules).set({ pausedAt: null, ...markColumns(marks) }).where(eq(permissionRules.id, same.id));
      return 'ok';
    }
    if (rules.length >= PERMISSION_RULE_LIMIT) return 'full';
    await tx.insert(permissionRules).values({ userId, no: (rules.at(-1)?.no ?? 0) + 1, text, ...markColumns(marks) });
    return 'ok';
  });
}

export interface SettingContext {
  /** 채팅으로 가입을 마쳤을 때 초대한 사람의 알림을 맡긴다. */
  noticeQueue?: InviteNoticeQueue;
  db: Db;
  redis: Redis;
  userId: string;
  /** 이 차례의 사용자 말풍선. 알림 말풍선의 중복 방지 키다. */
  messageId: string;
  /** 이 차례의 가장 최근 사용자 말. `quote` 는 여기의 부분 문자열이어야 한다. */
  userText: string;
  /** 이 차례의 프롬프트에 넣은 확정한 약속의 장소. 상대 쪽이 지었을 수 있는 글이다(명세 05 §6). */
  places?: string[];
  /** 이 차례에 모델이 읽은 것의 표시. 저장하는 예외 글에 남긴다(명세 08 §10). */
  marks?: Marks;
}

export const QUOTE_MISMATCH_TEXT = 'quote 가 사용자의 가장 최근 말에 없어 실행하지 않았다. 사용자가 분명히 말한 것만 저장한다.';

const NOT_LOOK_TEXT = '모습·색·모양·재질을 말한 것이 아니어서 저장하지 않았다. 바꿀 값을 모르면 open_screen(pickle) 을 부른다.';
export const NOT_STYLE_TEXT = 'quote 에 그 말투로 말투를 바꿔 달라는 말이 없어 저장하지 않았다. 바꿨다고 말하지 않는다.';

export const PLACE_IN_RULE_TEXT = '예외 글에 약속 장소의 글이 들어 있고 사용자는 말하지 않아 저장하지 않았다.';

export const NOT_LASTING_TEXT = 'lasting 이 사용자의 가장 최근 말에 없어 저장하지 않았다. 다음 일에도 적용하라는 말일 때만 저장한다.';

/** 수준 바꾸기 결과에 붙인다. 이 글은 넘겨받는 작업에도 실려, 작업이 「어디까지 알아서 하라는 뜻인지」 되묻지 않게 한다(#274). */
export const LEVEL_HANDLED_TEXT = '수준을 바꾸라는 말은 이것으로 처리가 끝났다. 그 뜻이나 범위를 되묻지 않는다. 기다리는 일의 카드는 그대로 둔다.';

export const NOTICE_SENT_TEXT = '알림 말풍선은 서버가 이미 냈다. 바꿨다는 말을 하지 않는다. 이 도구를 부르며 쓴 글은 사용자에게 보이지 않는다. 사용자의 말에 다른 부탁이나 질문이 있으면 그것에만 답하고, 없으면 아무 글도 쓰지 않는다';

/** 값·이벤트·알림 말풍선을 한 트랜잭션에 쓰고 커밋 뒤 발행한다. 이미 그 값이면 false. */
async function applyLevel(c: SettingContext, level: keyof typeof AUTONOMY_NOTICES): Promise<boolean> {
  let inviter: string | undefined;
  const envs = await c.db.transaction(async (tx) => {
    const changed = await changeAutonomyTx(tx, c.userId, level, (id) => (inviter = id));
    if (!changed) return [];
    const notice = await postMessageTx(tx, { userId: c.userId, role: 'pickle', kind: 'text', body: { text: AUTONOMY_NOTICES[level] }, clientId: `autonomy:${c.messageId}:${level}` });
    return [changed, ...(notice.env ? [notice.env] : [])];
  });
  for (const env of envs) await publishEnvelope(c.redis, c.userId, env);
  if (inviter) await tellInviter(c.db, c.redis, c.noticeQueue, inviter, c.userId);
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
  if (call.name === SET_SPEECH_STYLE) {
    const parsed = parseSpeechInput(call.input);
    if (!parsed.ok) return fail(parsed.error);
    const { style, quote } = parsed.value;
    if (!c.userText.includes(quote)) return fail(QUOTE_MISMATCH_TEXT);
    if (!saysStyle(style, quote)) return fail(NOT_STYLE_TEXT);
    await c.db.update(pickles).set({ speechStyle: style }).where(eq(pickles.userId, c.userId));
    return { call, ok: true, text: `${JSON.stringify({ ok: true, style })}\n지금부터 사용자에게 ${speechWord(style)}로 답한다.` };
  }
  if (call.name === SET_PICKLE_LOOK) {
    const parsed = parseLookInput(call.input);
    if (!parsed.ok) return fail(parsed.error);
    if (!c.userText.includes(parsed.value.quote)) return fail(QUOTE_MISMATCH_TEXT);
    if (!saysLook(parsed.value.quote)) return fail(NOT_LOOK_TEXT);
    const look = mergeLook(await readLook(c.db, c.userId), parsed.value);
    if (!(await saveLook(c.db, c.redis, c.userId, look))) return fail('피클이 아직 없어 저장하지 못했다.');
    return { call, ok: true, text: `${JSON.stringify({ ok: true, look })}\n피클의 모습을 바꿨다. 짧게 알린다.` };
  }
  if (call.name !== SET_PERMISSION_RULE) return fail(`알 수 없는 도구: ${call.name}`);
  const parsed = parseRuleInput(call.input);
  if (!parsed.ok) return fail(parsed.error);
  const input = parsed.value;
  if (!c.userText.includes(input.quote)) return fail(QUOTE_MISMATCH_TEXT);
  if (parsed.value.op === 'add' && !c.userText.includes(parsed.value.lasting)) return fail(NOT_LASTING_TEXT);
  if (input.op === 'add' && c.places?.some((place) => input.text.includes(place) && !c.userText.includes(place))) return fail(PLACE_IN_RULE_TEXT);
  // 대상 없는 「묻지 말고 해」는 예외가 아니라 자율 수준이다(#306).
  if (input.op === 'add' && isBlanketDelegation(input.text)) {
    const changed = await applyLevel(c, 'ask_when_needed');
    return { call, ok: true, ...(changed ? { noticed: true } : {}), text: `${JSON.stringify({ ok: true, level: 'ask_when_needed', ruleSaved: false })}\n${LEVEL_HANDLED_TEXT}${changed ? `\n${NOTICE_SENT_TEXT}` : ''}` };
  }
  if (input.op === 'add') {
    if ((await addRule(c.db, c.userId, input.text, c.marks)) === 'full') return fail(`예외가 ${PERMISSION_RULE_LIMIT}개라 저장하지 않았다. 사용자에게 「예외가 가득 찼어요. 지울 것을 고르세요」라고 전한다.`);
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
