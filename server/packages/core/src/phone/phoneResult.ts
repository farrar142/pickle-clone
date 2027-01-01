// 연습 전화의 결과: 정해진 꼴, `agreed` 다시 정하기, 고정 틀의 말풍선(명세 07 §8, #519).
import { and, eq, gte, inArray, isNull, notExists, sql } from 'drizzle-orm';
import { messages, phoneCalls, type DbExecutor } from '@pickle/db';
import { PHONE_TITLE, postMessage } from '@pickle/events';
import { phoneWhen, type PhoneAgreed, PhoneCallStatus, PhoneOutcome, PhoneResult, PhoneTerms } from '@pickle/protocol';
import type { PhoneJob } from '@pickle/queues';
import type { FeatureDeps } from '../base/feature.js';
import { postRealPhoneResult } from './realPhoneResult.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** `agreed` 는 서버가 다시 정한다. 조건의 모든 칸이 결과에 있고 값이 같을 때만 `yes` 다. */
export function agreedOf(terms: PhoneTerms, input: Record<string, unknown>): PhoneAgreed {
  const keys = Object.keys(terms) as Array<keyof PhoneTerms>;
  if (!keys.length) return 'unclear';
  if (input.agreed === 'no') return 'no';
  return input.agreed === 'yes' && keys.every((k) => input[k] === terms[k]) ? 'yes' : 'unclear';
}

const hasTerms = (terms: PhoneTerms | undefined) => Object.keys(terms ?? {}).length > 0;

/** 조건이 없는 전화의 답. 이야기를 마친 전화에서만 남는다. */
const answerOf = (outcome: PhoneOutcome, said: unknown): PhoneAgreed =>
  (outcome === 'done' || outcome === 'not_done') && (said === 'yes' || said === 'no') ? said : 'unclear';

/** `end_call` 의 입력을 저장할 꼴로. 자유 글은 남기지 않는다. */
export function resultOf(terms: PhoneTerms, input: unknown): PhoneResult {
  const i = (input ?? {}) as Record<string, unknown>;
  const outcome: PhoneOutcome = i.outcome === 'done' || i.outcome === 'not_done' || i.outcome === 'needs_owner' ? i.outcome : 'cut';
  return {
    outcome,
    agreed: agreedOf(terms, i),
    ...(hasTerms(terms) ? {} : { answer: answerOf(outcome, i.answer) }),
    ...(typeof i.date === 'string' && DATE.test(i.date) ? { date: i.date } : {}),
    ...(typeof i.time === 'string' && TIME.test(i.time) ? { time: i.time } : {}),
    ...(Number.isInteger(i.price) && (i.price as number) >= 0 && (i.price as number) < 1e9 ? { price: i.price as number } : {}),
  };
}

const REPORTED = ['completed', 'no_answer', 'declined', 'failed'] as const;
type Reported = (typeof REPORTED)[number];
const STATUS_WORD: Record<Reported, string> = { completed: '통화 종료', no_answer: '응답 없음', declined: '안 받음', failed: '연결 실패' };
const AGREED_LINE: Record<PhoneAgreed, string> = { yes: '상대가 조건대로 답했어요', no: '조건대로 되지 않았어요', unclear: '확인이 필요해요' };
const ANSWER_LINE: Record<PhoneAgreed, string> = { yes: '그렇다고 답했어요', no: '아니라고 답했어요', unclear: AGREED_LINE.unclear };
/** 걸기 전에 정한 용건 한 줄. 끝의 마침표와 줄바꿈은 뺀다. */
const asked = (purpose: string) => purpose.replace(/\s+/g, ' ').trim().replace(/[.!。]+$/, '');
/** 「35,000원이라고」·「오후 3시라고」. */
const quoted = (value: string) => `${value}${(value.charCodeAt(value.length - 1) - 0xac00) % 28 ? '이라고' : '라고'} 답했어요`;
/** 「확인이 필요해요」의 까닭. 서버가 아는 상태로만 고른다. */
function unclearReason(result: PhoneResult | null, terms: boolean): string {
  if (result?.outcome === 'needs_owner') return '나에게 물은 것의 답을 기다리다 끝났어요';
  if (!result || result.outcome === 'cut') return '이야기를 마치기 전에 통화가 끝났어요';
  return terms ? '조건대로 되는지 상대가 분명히 말하지 않았어요' : '답은 「대화 보기」에서 확인해 주세요';
}

/** 알림의 본문(명세 07 §8). */
export const ringPushBody = (label: string) => `${label} 역할로 받아 주세요`;
export const ASKING_PUSH_BODY = '피클이 물어볼 것이 있어요';

const NOT_REAL = '실제로 예약·결제·약속된 것은 없어요';

/** 말풍선의 글과 이력에 남는 한 줄. 모델이 쓴 글은 없다. */
export function phoneResultText(p: { label: string; purpose?: string; status: PhoneCallStatus; result: PhoneResult | null; terms?: PhoneTerms }): { text: string; record: string; push: string } {
  const word = STATUS_WORD[p.status as Reported];
  const price = p.result?.price === undefined ? undefined : `${p.result.price.toLocaleString('ko-KR')}원`;
  const values = [p.result?.date, p.result?.time, price].filter(Boolean).join(' · ');
  const shown = [phoneWhen(p.result?.date, p.result?.time), price].filter(Boolean).join(' · ');
  const terms = hasTerms(p.terms);
  const answer = p.result?.answer ?? 'unclear';
  // 그렇다·아니다로 답할 수 없는 물음은 상대가 말한 값이 답이다.
  const value = !terms && p.status === 'completed' && p.result?.outcome === 'done' && answer === 'unclear' ? shown : '';
  const said = p.status !== 'completed' ? null : terms ? AGREED_LINE[p.result?.agreed ?? 'unclear'] : value ? quoted(value) : ANSWER_LINE[answer];
  const line = said && !terms ? [asked(p.purpose ?? ''), said].filter(Boolean).join(' · ') : said;
  const reason = said === AGREED_LINE.unclear ? unclearReason(p.result, terms) : null;
  return {
    text: [`${PHONE_TITLE} · ${p.label} · ${word}`, value ? '' : shown, line, reason, NOT_REAL].filter(Boolean).join('\n'),
    push: `${p.label} · ${said ?? word}`,
    record: [`[기록] ${PHONE_TITLE}(실제 아님)`, p.label, word, values].filter(Boolean).join(' · '),
  };
}

const clientIdOf = (phoneCallId: string) => `phone-result:${phoneCallId}`;

/** 끝난 전화의 결과 말풍선과 알림. 여러 번 불러도 하나다. 취소·삭제한 전화에는 없다. */
export async function postPhoneResult(deps: Pick<FeatureDeps, 'db' | 'redis' | 'push'>, job: PhoneJob): Promise<void> {
  const [mine] = await deps.db.select({ practice: phoneCalls.practice }).from(phoneCalls).where(and(eq(phoneCalls.id, job.phoneCallId), eq(phoneCalls.userId, job.userId)));
  // 실제 전화의 결과 글은 「연습 전화」 틀을 쓰지 않는다(명세 14 §12).
  if (mine && !mine.practice) return postRealPhoneResult(deps, job, clientIdOf(job.phoneCallId));
  const [phone] = await deps.db
    .select({ label: phoneCalls.label, purpose: phoneCalls.purpose, status: phoneCalls.status, result: phoneCalls.result, terms: phoneCalls.terms })
    .from(phoneCalls)
    .where(and(eq(phoneCalls.id, job.phoneCallId), eq(phoneCalls.userId, job.userId), eq(phoneCalls.practice, true), isNull(phoneCalls.deletedAt), inArray(phoneCalls.status, [...REPORTED])));
  if (!phone) return;
  const { text, record, push } = phoneResultText({ label: phone.label, purpose: phone.purpose, status: phone.status, result: phone.result as PhoneResult | null, terms: phone.terms as PhoneTerms });
  const { created } = await postMessage(deps.db, deps.redis, { userId: job.userId, role: 'pickle', kind: 'text', body: { text, fromCall: job.phoneCallId, record }, clientId: clientIdOf(job.phoneCallId) });
  if (created) await deps.push.sendNotice?.(job.userId, { type: 'phone', phoneCallId: job.phoneCallId, title: PHONE_TITLE, body: push }, { chatPost: true });
}

/** 하루 안에 끝났는데 결과 말풍선이 없는 전화. */
export async function unreportedPhones(db: DbExecutor, now: Date): Promise<PhoneJob[]> {
  const posted = db
    .select({ one: sql`1` })
    // rewound-ok: 이미 알렸는지 본다
    .from(messages)
    .where(and(eq(messages.userId, phoneCalls.userId), eq(messages.clientId, sql`'phone-result:' || ${phoneCalls.id}`)));
  return db
    .select({ phoneCallId: phoneCalls.id, userId: phoneCalls.userId })
    .from(phoneCalls)
    .where(and(inArray(phoneCalls.status, [...REPORTED]), isNull(phoneCalls.deletedAt), gte(phoneCalls.endedAt, new Date(now.getTime() - 24 * 60 * 60_000)), notExists(posted)));
}
