/**
 * 대화 모델이 부른 카드 도구를 실행한다(둘째 조각 명세 §6). 승인·닫기 앞에서 서버가 안전장치를 거치고,
 * 확정은 버튼과 같은 길, 도는 작업에는 전달(§4)이다. 확정·전달과 「처리한 말」 표식(`body.answered`)은 한 트랜잭션이다.
 */
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  APPROVE_CARD,
  CANCEL_WORK,
  canApprove,
  picksOnly,
  pickOption,
  canClose,
  onlyPayTalk,
  CHANGE_WORK,
  hasRuleTalk,
  logFailure,
  parseCardCall,
  type AgentCall,
  type CardCall,
  type Reply,
  type RunningTask,
} from '@pickle/agent';
import { cards, messages, permissionRequests, tasks, type Db, notRewound } from '@pickle/db';
import { announcePermissionAnswer, applyPermissionAnswerTx, postMessage, publishStatus } from '@pickle/events';
import type { Redis } from 'ioredis';
import { dismissButtonCard, type ButtonCard } from './buttonCards.js';
import type { WaitingPermission } from './promptState.js';
import { interruptTask, type ResumeQueue, type Stopped } from '../task/interrupt.js';
import { allStoppedText, cardRefusedText } from '../base/texts.js';

/** 카드에 남기는 채팅 답의 길이(코드 포인트). 말풍선 원문은 그대로다. */
const ANSWER_TEXT_LIMIT = 200;

const PASSWORD_TALK = /비밀\s?번호|비번|암호|패스워드/;

export const clipAnswer = (s: string) => ([...s].length > ANSWER_TEXT_LIMIT ? `${[...s].slice(0, ANSWER_TEXT_LIMIT - 1).join('')}…` : s);

export interface CardTurn {
  userId: string;
  messageId: string;
  /** 이번 말: 아직 처리하지 않은 사용자 말 전부. */
  text: string;
  /** 그 가운데 가장 앞 말의 번호. 이보다 뒤에 뜬 카드는 승인하지 않는다. */
  firstSeq: number;
  /** 피클의 마지막 말풍선. */
  said: { seq: number; text: string } | null;
  open: WaitingPermission[];
  running: RunningTask[];
  /** 단추로만 되는 카드. 말로는 닫기만 한다. */
  buttons?: ButtonCard[];
  computerQueue?: ResumeQueue;
}

export interface CardOutcome {
  results: Array<{ call: AgentCall; ok: boolean; text: string }>;
  /** 카드·작업을 하나라도 움직였다. */
  moved: boolean;
  /** 안전장치에 걸려 낼 고정 안내. */
  refused: string | null;
  /** 바꾸는 말이라 같은 응답의 새 작업 호출은 실행하지 않는다(같은 내용의 카드가 둘 뜨지 않게). */
  changing: boolean;
  /** 이 처리 말고 답할 것이 함께 있다. */
  otherRequest: boolean;
  /** 그만둔 것이 있다. */
  cancelled: boolean;
}

type Deps = { db: Db; redis: Redis };

const QUOTE_MISMATCH = 'quote 가 사용자의 이번 말에 없어 실행하지 않았다. 사용자가 분명히 말한 것만 처리한다.';
const UNKNOWN_ID = '그 id 의 열린 카드·도는 작업이 없어 실행하지 않았다.';
const REFUSED = '서버가 실행하지 않았다. 카드와 작업은 그대로다.';
const LOST = '그 사이 답이 확정되었거나 작업이 끝나 닿지 않았다. 바꿨다·그만뒀다·승인했다고 말하지 않는다.';
const DONE = '처리했다. 결과는 이어 가는 작업이 말한다. 이 처리를 두고 덧붙여 말하지 않는다.';

/** 피클의 마지막 말풍선보다 먼저 떠 있던 카드·작업. */
async function replyOf(db: Db, t: CardTurn): Promise<Reply | null> {
  if (!t.said) return null;
  const started = t.running.length
    ? await db
        .select({ id: cards.taskId, seq: messages.seq })
        .from(cards)
        .innerJoin(messages, and(eq(messages.id, cards.messageId), notRewound))
        .where(and(inArray(cards.taskId, t.running.map((r) => r.taskId)), isNull(cards.requestId)))
    : [];
  const before = [...t.open.map((r) => ({ id: r.requestId, seq: r.seq })), ...started].filter((c) => c.seq != null && c.seq < t.said!.seq);
  return { text: t.said.text, after: new Set(before.map((c) => c.id!)) };
}

interface Answer {
  card: WaitingPermission;
  optionId: string | null;
  kind: 'approve' | 'change' | 'cancel';
  instruction?: string;
  passwordUnknown?: boolean;
  usernameUnknown?: boolean;
}

/** 열린 요청을 채팅 답으로 확정한다. 그 사이 확정됐으면 false. */
async function confirm(deps: Deps, t: CardTurn, a: Answer): Promise<boolean> {
  const { db, redis } = deps;
  const { userId, messageId } = t;
  const out = await db.transaction(async (tx) => {
    const [r] = await tx.select().from(permissionRequests).where(and(eq(permissionRequests.id, a.card.requestId), eq(permissionRequests.userId, userId))).for('update').limit(1);
    if (r?.status !== 'open') return null;
    const [task] = await tx.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, r.taskId)).limit(1);
    if (task?.status !== 'awaiting_permission') return null;
    const envs = await applyPermissionAnswerTx(tx, { userId, requestId: r.id, taskId: r.taskId, optionId: a.optionId, answerText: clipAnswer(t.text), answeredBy: 'chat', superseded: a.kind === 'change', declined: a.kind === 'cancel', passwordUnknown: a.passwordUnknown, usernameUnknown: a.usernameUnknown, at: new Date() }, async () => {
      await tx
        .update(messages)
        .set({ body: sql`${messages.body} || ${JSON.stringify({ answered: { requestId: r.id, optionId: a.optionId, ...(a.instruction ? { instruction: a.instruction } : {}) } })}::jsonb` })
        .where(eq(messages.id, messageId));
      return null;
    });
    return { envs, taskId: r.taskId };
  });
  if (!out) return false;
  // 이어 가는 작업이 상태 줄을 새로 쓰므로, 깨우기 전에 이 차례의 「생각 중」을 지운다.
  await publishStatus(redis, userId, null);
  await announcePermissionAnswer(redis, { userId, requestId: a.card.requestId, ...out });
  // 버튼 답과 같다: 컨테이너를 이미 내렸으면 이 job 이 잇는다. 못 넣어도 worker 의 1분 정리가 다시 넣는다.
  await t.computerQueue?.enqueueResume?.(out.taskId, userId, a.card.requestId).catch((e) => logFailure('resume_enqueue_failed', { userId, taskId: out.taskId }, e));
  return true;
}

/** 바꾸는 말로 확정한 답에 대화 모델이 풀어 쓴 「바꾼 뒤에 할 일」. */
export async function changeInstruction(db: Db, userId: string, requestId: string): Promise<string | null> {
  const [m] = await db
    .select({ body: messages.body })
    .from(messages)
    .where(and(notRewound, eq(messages.userId, userId), sql`${messages.body}->'answered'->>'requestId' = ${requestId}`))
    .orderBy(asc(messages.seq))
    .limit(1);
  return (m?.body as { answered?: { instruction?: string } } | undefined)?.answered?.instruction ?? null;
}

/** 작업들에 전한다. 하나라도 닿았으면 true. */
async function tell(deps: Deps, t: CardTurn, taskIds: string[], kind: 'cancel' | 'change', text: string, collect?: Stopped[]): Promise<boolean> {
  let delivered = false;
  // 여럿이면 마지막 것에만 표식을 남긴다: 중간에 죽으면 차례 재시도가 다시 전한다.
  for (const [i, taskId] of taskIds.entries()) delivered = (await interruptTask({ ...deps, computerQueue: t.computerQueue }, { userId: t.userId, taskId, kind, text: clipAnswer(text), collect, ...(i === taskIds.length - 1 ? { messageId: t.messageId } : {}) })) || delivered;
  // 이어 가는 작업이 상태 줄을 새로 쓰므로 이 차례의 「생각 중」을 지운다.
  if (delivered) await publishStatus(deps.redis, t.userId, null);
  return delivered;
}

type Verdict = { result: 'done' | 'lost' | 'refused' } | { result: 'invalid'; text: string };

const BUTTON_ONLY = '이 카드는 단추로만 된다. 말로 승인하거나 바꿀 수 없다. 카드의 단추를 눌러 달라고 한다. 그만두려면 cancel_work 를 부른다.';

const invalid = (text: string): Verdict => ({ result: 'invalid', text });

/** 카드 도구 호출 하나. [reply] 는 안전장치가 본다. */
async function runCardCall(deps: Deps, t: CardTurn, c: CardCall, reply: Reply | null): Promise<Verdict> {
  if (!t.text.includes(c.quote)) return invalid(QUOTE_MISMATCH);
  const cardOf = (id: string) => t.open.find((r) => r.requestId === id);
  const known = (id: string) => cardOf(id) !== undefined || t.running.some((r) => r.taskId === id);
  const taskOf = (id: string) => cardOf(id)?.taskId ?? id;
  const done = (ok: boolean): Verdict => ({ result: ok ? 'done' : 'lost' });
  const closable = (ids: string[], cancel: boolean) => canClose(t.text, ids, t.open, t.running, reply, cancel);
  const cancelCard = async (card: WaitingPermission): Promise<Verdict> => {
    if (card.takeover) return done(await tell(deps, t, [card.taskId], 'cancel', t.text));
    const optionId = card.input ? 'stop' : (card.options.find((o) => o.declines)?.id ?? null);
    if (await confirm(deps, t, { card, optionId, kind: 'cancel' })) return done(true);
    // 버튼이 먼저 확정했다: 그만두라는 말은 그 작업에 전한다.
    return done(await tell(deps, t, [card.taskId], 'cancel', t.text));
  };

  // 「비밀번호를 모르겠어요」는 그만두라는 말이 아니라 로그인 카드의 단추와 같은 답이다.
  if (c.name === CANCEL_WORK && (c.passwordUnknown || c.usernameUnknown)) {
    const logins = t.open.filter((r) => r.login);
    const card = logins.find((r) => c.ids.includes(r.requestId));
    if (!card) return invalid(UNKNOWN_ID);
    // 열린 로그인 카드가 하나뿐이고 비밀번호를 두고 한 말이면 어느 카드인지 분명하다.
    if (!(logins.length === 1 && PASSWORD_TALK.test(t.text)) && !closable([card.requestId], true)) return { result: 'refused' };
    return done(await confirm(deps, t, { card, optionId: 'forgot', kind: 'cancel', ...(c.passwordUnknown ? { passwordUnknown: true } : { usernameUnknown: true }) }));
  }

  const button = (id: string) => (t.buttons ?? []).some((b) => b.id === id);
  if (c.name === APPROVE_CARD) {
    if (button(c.card)) return invalid('이 카드는 단추로만 된다. 말로 승인되지 않는다. 단추를 눌러 달라고 한다.');
    const card = cardOf(c.card);
    if (!card) return invalid(UNKNOWN_ID);
    if (card.buttonOnly) return invalid(BUTTON_ONLY);
    if (card.input) return invalid('입력 카드는 채팅 말로 승인되지 않는다. 사용자가 카드에서 입력해야 한다.');
    // 간편결제는 콕 집어 말해야 고른다. 그냥 「응」은 원래의 선택지다.
    const yes = card.options.filter((o) => !o.declines && !o.wallet);
    // 어느 단추를 말했는지는 사용자의 말에서 서버가 정한다. 모델이 고른 것과 다르면 승인하지 않고 되묻는다.
    const said = pickOption(t.text, card);
    const pointed = said.kind === 'one' ? card.options.find((o) => o.id === said.optionId) : undefined;
    if (said.kind === 'unclear' || (pointed && !pointed.declines && c.optionId && c.optionId !== pointed.id)) return invalid('말이 가리키는 선택지가 분명하지 않거나 option_id 와 달라 승인하지 않았다. 어느 것인지 되묻는다.');
    const option = pointed ?? (c.optionId ? card.options.find((o) => o.id === c.optionId) : yes.length === 1 || card.choice ? yes[0] : undefined);
    if (!option) return invalid(`고른 선택지가 분명하지 않아 승인하지 않았다. option_id 는 ${card.options.map((o) => o.id).join('|')} 가운데 하나다. 모르면 되묻는다.`);
    if (option.declines) return closable([card.requestId], true) ? cancelCard(card) : { result: 'refused' };
    const repliedAfter = reply?.after.has(card.requestId) ?? false;
    // 돈이 걸린 선택은 모델이 고른 것이 아니라 사용자의 말이 가리켜야 한다.
    const mustPoint = !card.choice && (yes.length > 1 || option.wallet || unnamedPay(card, t.text));
    if (mustPoint && !pointed) return invalid('선택지가 여럿이라 어느 것인지 말해야 고른다. 승인하지 않았으니 어느 것인지 되묻는다.');
    if (card.seq == null || card.seq >= t.firstSeq || (!card.choice && !canApprove(t.text, card, t.open, repliedAfter) && !(mustPoint && picksOnly(t.text, card, t.open)))) return { result: 'refused' };
    return done(await confirm(deps, t, { card, optionId: option.id, kind: 'approve' }));
  }

  if (c.name === CHANGE_WORK) {
    if (!known(c.id)) return invalid(UNKNOWN_ID);
    if (!closable([c.id], false)) return { result: 'refused' };
    const said = `${c.instruction} (${t.text})`;
    const card = cardOf(c.id);
    if (card?.buttonOnly) return invalid(BUTTON_ONLY);
    if (card && !card.takeover && (await confirm(deps, t, { card, optionId: null, kind: 'change', instruction: c.instruction }))) return done(true);
    return done(await tell(deps, t, [taskOf(c.id)], 'change', said));
  }

  const buttons = c.all ? (t.buttons ?? []).map((b) => b.id) : c.ids.filter(button);
  const all = [...t.open.map((r) => r.requestId), ...t.running.map((r) => r.taskId)];
  const ids = c.all ? all : c.ids.filter((id) => !button(id));
  if (ids.length + buttons.length === 0 || !ids.every(known)) return invalid(UNKNOWN_ID);
  let dismissed = false;
  for (const id of buttons) dismissed = (await dismissButtonCard(deps.db, deps.redis, t.userId, id)) || dismissed;
  if (ids.length === 0) return done(dismissed);
  if (!closable(ids, true)) return { result: 'refused' };
  const only = ids.length === 1 ? cardOf(ids[0]!) : undefined;
  if (only) return cancelCard(only);
  const stopped: Stopped[] = [];
  const delivered = await tell(deps, t, ids.map(taskOf), 'cancel', t.text, stopped);
  if (stopped.length > 0) await postMessage(deps.db, deps.redis, { userId: t.userId, role: 'pickle', kind: 'text', body: { text: allStoppedText(stopped) }, clientId: `stop-all:${t.messageId}` });
  return done(delivered);
}

const idsOf = (c: CardCall): string[] | 'all' => (c.name === APPROVE_CARD ? [c.card] : c.name === CHANGE_WORK ? [c.id] : c.all ? 'all' : c.ids);

/** 말과 카드 글은 남기지 않는다. */
const trace = (t: CardTurn, startedAt: number, tool: string, ids: string[] | 'all', result: string) =>
  console.log('[worker] card_moved', JSON.stringify({ userId: t.userId, messageId: t.messageId, tool, ids, textLength: [...t.text].length, elapsedMs: Date.now() - startedAt, result }));

/** 한 응답의 카드 도구 호출들. */
export async function runCardCalls(deps: Deps, t: CardTurn, calls: AgentCall[]): Promise<CardOutcome> {
  const out: CardOutcome = { results: [], moved: false, refused: null, changing: false, otherRequest: false, cancelled: false };
  if (calls.length === 0) return out;
  const startedAt = Date.now();
  const reply = await replyOf(deps.db, t);
  const parsed = calls.map((call) => ({ call, input: parseCardCall(call.name, call.input) }));
  // 같은 카드에 승인과 다른 도구가 함께 있으면 승인은 버린다.
  const others = parsed.flatMap((p) => (p.input.ok && p.input.value.name !== APPROVE_CARD ? [idsOf(p.input.value)] : []));
  const contested = (id: string) => others.some((ids) => ids === 'all' || ids.includes(id));
  for (const { call, input } of parsed) {
    const fail = (text: string) => out.results.push({ call, ok: false, text });
    if (!input.ok) {
      fail(input.error);
      continue;
    }
    const c = input.value;
    out.otherRequest ||= c.otherRequest;
    out.changing ||= c.name === CHANGE_WORK && !c.otherRequest;
    const verdict: Verdict = c.name === APPROVE_CARD && contested(c.card) ? invalid('바꾸거나 그만두는 호출이 함께 있어 승인하지 않았다.') : await runCardCall(deps, t, c, reply);
    trace(t, startedAt, c.name, idsOf(c), verdict.result);
    if (verdict.result === 'invalid') fail(verdict.text);
    else if (verdict.result === 'lost') fail(LOST);
    else if (verdict.result === 'refused') {
      fail(REFUSED);
      // 카드가 없으면 버튼 안내를 낼 것이 없다: 모델이 되묻는다.
      if (t.open.length > 0) out.refused = cardRefusedText([...t.open, ...t.running].map((r) => r.title));
    } else {
      out.results.push({ call, ok: true, text: DONE });
      out.moved = true;
      out.cancelled ||= c.name === CANCEL_WORK && !c.passwordUnknown && !c.usernameUnknown;
    }
  }
  return out;
}

/** 간편결제가 있는 카드에 결제의 말만 했다: 어느 단추인지 되묻는다. */
const unnamedPay = (card: WaitingPermission, text: string): boolean => card.options.some((o) => o.wallet) && onlyPayTalk(text);

/**
 * 뜻이 하나뿐인 승인은 모델을 부르지 않고 확정한다: 말 하나, 열린 카드 한 장, 도는 작업 없음, 카드가 뜬 뒤 피클의 말 없음,
 * 하는 쪽 선택지 하나. 규칙 말이 섞였으면 모델이 본다.
 */
export async function approveAtOnce(deps: Deps, t: CardTurn): Promise<boolean> {
  const [card] = t.open;
  if (!card || t.open.length !== 1 || t.running.length > 0 || card.input || card.buttonOnly || card.seq == null || card.seq >= t.firstSeq) return false;
  if ((t.said && t.said.seq > card.seq) || hasRuleTalk(t.text)) return false;
  const yes = card.options.filter((o) => !o.declines && !o.wallet);
  const said = pickOption(t.text, card);
  if (yes.length !== 1 || said.kind === 'unclear' || (said.kind === 'none' && unnamedPay(card, t.text)) || (said.kind === 'one' && said.optionId !== yes[0]!.id) || !canApprove(t.text, card, t.open, false)) return false;
  const startedAt = Date.now();
  const ok = await confirm(deps, t, { card, optionId: yes[0]!.id, kind: 'approve' });
  trace(t, startedAt, 'at_once', [card.requestId], ok ? 'done' : 'lost');
  return ok;
}
