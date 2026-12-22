import { and, asc, eq } from 'drizzle-orm';
import { parseRuleInput, PERMISSION_RULE_LIMIT, SET_PERMISSION_RULE, type AgentCall } from '@pickle/agent';
import { permissionRules, users, type Db } from '@pickle/db';

export interface SettingResult {
  call: AgentCall;
  ok: boolean;
  text: string;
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
  userId: string;
  /** 이 차례의 가장 최근 사용자 말. `quote` 는 여기의 부분 문자열이어야 한다. */
  userText: string;
}

export const QUOTE_MISMATCH_TEXT = 'quote 가 사용자의 가장 최근 말에 없어 실행하지 않았다. 사용자가 분명히 말한 것만 저장한다.';

/** `set_*` 호출 하나를 실행한다. 실패는 던지지 않고 모델에 돌려줄 글로 낸다. */
export async function runSettingTool(c: SettingContext, call: AgentCall): Promise<SettingResult> {
  const fail = (text: string): SettingResult => ({ call, ok: false, text });
  if (call.name !== SET_PERMISSION_RULE) return fail(`알 수 없는 도구: ${call.name}`);
  const parsed = parseRuleInput(call.input);
  if (!parsed.ok) return fail(parsed.error);
  const input = parsed.value;
  if (!c.userText.includes(input.quote)) return fail(QUOTE_MISMATCH_TEXT);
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
