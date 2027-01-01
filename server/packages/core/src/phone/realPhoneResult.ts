// 실제 전화의 결과 말풍선과 알림(명세 14 §11). 상대가 한 말은 묻는 전화의 답과 상대가 끊은 통화에만 번호를 가려 싣고, 기록 줄에는 넣지 않는다.
import { and, asc, eq, isNull } from 'drizzle-orm';
import { phoneCalls, phoneLines, phoneQuestions, phoneUsage } from '@pickle/db';
import { expirePhoneQuestions, postMessage, publishEnvelope } from '@pickle/events';
import { cardWhen, maskNumberLike, realPhoneAnswerText, realPhoneDeclinedText, realPhoneHeardText, realPhoneResultText, isBookingKind, NOT_CONFIRMED_TEXT, NUMBER_ASKED_TEXT, type PhoneCallKind, type PhoneCallStatus, type PhoneOutcome, type PhoneResult, type PhoneTerms } from '@pickle/protocol';
import type { PhoneJob } from '@pickle/queues';
import type { FeatureDeps } from '../base/feature.js';
import { asksToWait, asksWho, isBackchannel, isHello, isTransfer, REAL_TIMING } from './realRules.js';

export const REAL_PHONE_TITLE = '전화 대행';
const AGREED_ASK = '답을 들었어요';
/** 첫 문장의 끝말. 이 말까지 틀었으면 용건을 말한 것이다. */
const GREETED_END = '통화 내용은 글로 남아요.';
const HEARD_MAX = 200;
const CLOSING = /^(?:(?:네|예) )*(?:(?:감사합니다|고맙습니다|안녕히 ?(?:계세요|가세요)|들어가세요|수고하세요|수고하셨습니다)(?: |$))+$/;
/** 「네」「네 맞아요」처럼 맞장구만 있는 말. */
const AFFIRM = /^(?:(?:네|예|넵|아|음|어|응|맞아|맞아요|맞습니다|그래요|그렇습니다|그럼요)(?: |$))+$/;
const bare = (t: string) => t.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export interface RealResultInput {
  label: string;
  kind: PhoneCallKind | null;
  status: PhoneCallStatus;
  outcome: PhoneOutcome | 'busy' | null;
  result: PhoneResult | null;
  answered: boolean;
  connectedSeconds: number;
  reservedMinutes: number | null;
  /** 첫 문장을 끝까지 말했다. */
  greeted: boolean;
  openQuestion: boolean;
  /** 사용자가 적어 준 개인 번호(010)다. */
  personal?: boolean;
  /** 카드의 조건과 지금 예약. 확정 글의 인원·이름이 여기서 온다. */
  terms?: PhoneTerms;
  existing?: { name?: string } | null;
  /** 통화에서 오간 말, 순서대로. */
  said?: Array<{ speaker: string; text: string }>;
}

const greetedAt = (said: NonNullable<RealResultInput['said']>): number => said.findIndex((l) => l.speaker === 'pickle' && l.text.endsWith(GREETED_END));

/** 용건을 말한 뒤 상대가 한 말에서 인사·기다림·끝인사를 뺀 것. 바깥에서 온 글이라 말풍선에만 싣고 번호 꼴은 가린다. 없으면 빈 글. */
export function answerHeard(p: Pick<RealResultInput, 'label' | 'said'>): string {
  const said = p.said ?? [];
  const words = said
    .slice(greetedAt(said) + 1)
    .filter((l) => l.speaker === 'other')
    .map((l) => l.text.trim())
    .filter((t) => !(isBackchannel(t) || isHello(t, p.label) || asksToWait(t) || asksWho(t) || isTransfer(t) || CLOSING.test(bare(t))))
    .map(maskNumberLike);
  // 내용 있는 답이 있으면 맞장구만 한 말은 뺀다.
  const content = words.filter((t) => !AFFIRM.test(bare(t)));
  const all = [...(content.length ? content : words).join(' ')];
  return all.length > HEARD_MAX ? `${all.slice(0, HEARD_MAX).join('')}…` : all.join('');
}

const answerWords = (p: RealResultInput): string => {
  const heard = answerHeard(p);
  return heard && `상대: 「${heard}」`;
};

const STATUS_WORD: Partial<Record<PhoneCallStatus, string>> = { completed: '통화 종료', no_answer: '응답 없음', declined: '안 받음', failed: '연결 실패' };
/** 일이 끝까지 안 됐을 때의 글. 예약·변경·취소, 묻기, 전하기. */
function unfinished(kind: PhoneCallKind | null): { check: string; broken: string } {
  if (kind === 'ask') return { check: '답을 못 들었어요. 직접 확인해 주세요.', broken: '답을 다 못 들었을 수 있으니 확인해 주세요.' };
  if (kind === 'tell') return { check: '전했는지 확인하지 못했어요. 직접 확인해 주세요.', broken: '전해지지 않았을 수 있으니 확인해 주세요.' };
  return { check: '확정은 못 했어요. 직접 확인해 주세요.', broken: '확정된 것으로 보지 말고 확인해 주세요.' };
}

function line(p: RealResultInput): string {
  const named = (text: string) => `${p.label} · ${text}`;
  const { check, broken } = unfinished(p.kind);
  const brokenText = `전화가 중간에 끊겼어요. ${broken}`;
  const direct = p.personal ? ' 전하지 못했어요. 직접 연락해 주세요.' : '';
  if (p.status === 'no_answer') return named(`전화에 응답이 없었어요.${direct}`);
  if (p.status === 'declined') return named(p.outcome === 'busy' ? `통화 중이라 못 받았어요.${direct}` : `전화를 받지 않았어요.${direct}`);
  if (p.status === 'failed') {
    if (p.outcome === 'wrong_number') return '없는 번호예요. 번호를 확인해 주세요.';
    return p.answered ? brokenText : '전화가 연결되지 않았어요. 잠시 뒤 다시 부탁해 주세요.';
  }
  const result: PhoneResult = p.result ?? { outcome: (p.outcome === 'busy' ? null : p.outcome) ?? 'cut', agreed: 'unclear' };
  if (result.numberAsked) return named(`${NUMBER_ASKED_TEXT}. ${check}`);
  // 상대가 끊은 통화는 기록 화면과 같은 글에 상대의 말을 붙인다.
  if (result.endedBy === 'other' && (result.outcome === 'cut' || result.outcome === 'done' || result.outcome === 'not_done')) {
    const early = isBookingKind(p.kind) ? `상대가 바로 끊었어요 · ${NOT_CONFIRMED_TEXT}` : '상대가 바로 끊었어요.';
    const head = result.outcome === 'cut' && result.early ? early : realPhoneResultText(p.kind, result);
    return [named(head), realPhoneHeardText(result)].filter(Boolean).join('\n');
  }
  switch (result.outcome) {
    case 'refused':
      return named('AI 전화를 원하지 않아 끊었어요. 이 번호로는 다시 걸지 않아요.');
    case 'no_speech':
      return named('받았지만 말이 없어 용건을 말하지 않고 끊었어요.');
    case 'voicemail':
      return named(p.personal ? `받지 않고 음성 사서함으로 넘어갔어요.${direct}` : p.kind === 'tell' ? '받지 않고 음성 사서함으로 넘어가 말을 전하지 못했어요.' : '받지 않고 음성 사서함으로 넘어갔어요.');
    case 'identity_required':
      return '본인 확인이 필요해 멈췄어요. 직접 전화해 주세요.';
    case 'ars_failed':
      return '자동 안내를 넘지 못했어요. 직접 전화해 주세요.';
    case 'wrong_number':
      return named('그 번호가 아니라고 해요. 번호를 확인해 주세요.');
    case 'needs_owner':
      return p.openQuestion ? named('물어볼 것이 생겨 다시 전화하겠다고 하고 끊었어요. 답해 주시면 다시 걸 수 있어요.') : check;
    case 'cut':
      if (p.reservedMinutes && p.connectedSeconds >= p.reservedMinutes * 60 - REAL_TIMING.wrapUpMs / 1000) {
        return `통화가 ${p.reservedMinutes}분을 넘어 끊었어요. ${broken}`;
      }
      return p.greeted ? brokenText : named('상대가 바로 끊었어요.');
    case 'done':
    case 'not_done': {
      if (result.unanswered) return named('답을 못 들었어요. 직접 확인해 주세요.');
      if (result.outcome === 'done' && result.agreed === 'yes') {
        const price = result.price === undefined ? '' : `${result.price.toLocaleString('ko-KR')}원`;
        const name = p.terms?.name ?? p.existing?.name;
        const values = [cardWhen(result.date, result.time), p.terms?.items, p.terms?.people && `${p.terms.people}명`, name && `${name} 이름으로`, price].filter(Boolean).join(' · ');
        return [named(realPhoneResultText(p.kind, result)), values].filter(Boolean).join('\n');
      }
      // 묻는 전화는 답을 들으면 끝이다.
      const answer = realPhoneAnswerText(p.kind, result);
      // 고른 값만으로는 답이 빠지므로 상대의 말이 있으면 그것을 보인다.
      if (answer || (result.outcome === 'done' && p.kind === 'ask')) return [named(AGREED_ASK), answerWords(p) || answer].filter(Boolean).join('\n');
      const declined = realPhoneDeclinedText(p.kind, result);
      return named(declined ? `${declined}.` : check);
    }
  }
}

export function realResultMessage(p: RealResultInput): { text: string; record: string; push: string } {
  const left = p.result?.numberLeft;
  const head = line(p);
  // 상대가 남긴 말은 위에 없으면 붙인다.
  const heard = p.result && p.status === 'completed' ? realPhoneHeardText(p.result).split('\n').filter((l) => l && !head.includes(l)) : [];
  const text = [head, ...heard, left === undefined ? '' : left ? '번호를 남겼어요.' : '번호는 남기지 않았어요.'].filter(Boolean).join('\n');
  return { text, push: text.split('\n')[0]!, record: ['[기록] 전화 대행', p.label, STATUS_WORD[p.status]].filter(Boolean).join(' · ') };
}

/** 일이 끝났거나 다시 걸 수 없는 결과면 남은 물음의 답은 쓸 곳이 없다. */
function answersUnused(kind: PhoneCallKind | null, result: PhoneResult | null): boolean {
  if (!result) return false;
  if (result.outcome === 'refused' || result.outcome === 'wrong_number') return true;
  return result.outcome === 'done' && (result.agreed === 'yes' || kind === 'ask');
}

/** 끝난 실제 전화의 결과. 여러 번 불러도 하나다. */
export async function postRealPhoneResult(deps: Pick<FeatureDeps, 'db' | 'redis' | 'push'>, job: PhoneJob, clientId: string): Promise<void> {
  const [phone] = await deps.db
    .select()
    .from(phoneCalls)
    .where(and(eq(phoneCalls.id, job.phoneCallId), eq(phoneCalls.userId, job.userId), eq(phoneCalls.practice, false), isNull(phoneCalls.deletedAt)));
  if (!phone) return;
  // 진행 중 알림부터 지운다. 주인이 끊은 전화는 결과 글이 여기가 아니라 API 에서 나간다.
  if (STATUS_WORD[phone.status] || phone.status === 'cancelled') await deps.push.sendNotice?.(job.userId, { type: 'phone_live', phoneCallId: phone.id, title: '', ended: '1' });
  if (!STATUS_WORD[phone.status]) return;
  if (phone.status === 'completed' && answersUnused(phone.kind, phone.result as PhoneResult | null)) {
    const { envs } = await deps.db.transaction((tx) => expirePhoneQuestions(tx, { userId: job.userId, phoneCallId: phone.id }));
    for (const env of envs) await publishEnvelope(deps.redis, job.userId, env);
  }
  const [said, open, usage] = await Promise.all([
    deps.db.select({ speaker: phoneLines.speaker, text: phoneLines.text }).from(phoneLines).where(eq(phoneLines.phoneCallId, phone.id)).orderBy(asc(phoneLines.seq)),
    deps.db.select({ id: phoneQuestions.id }).from(phoneQuestions).where(and(eq(phoneQuestions.phoneCallId, phone.id), eq(phoneQuestions.status, 'open'))).limit(1),
    phone.callId ? deps.db.select({ reserved: phoneUsage.reservedMinutes }).from(phoneUsage).where(eq(phoneUsage.callId, phone.callId)) : Promise.resolve([]),
  ]);
  const { text, record, push } = realResultMessage({
    label: phone.label,
    kind: phone.kind,
    status: phone.status,
    outcome: phone.outcome,
    result: phone.result as PhoneResult | null,
    answered: !!phone.answeredAt,
    connectedSeconds: phone.connectedSeconds ?? 0,
    reservedMinutes: usage[0]?.reserved ?? null,
    // 끊긴 첫 문장은 튼 데까지만 적혀 끝말이 없다.
    greeted: greetedAt(said) >= 0,
    said,
    terms: phone.terms as PhoneTerms,
    existing: phone.existing as { name?: string } | null,
    openQuestion: open.length > 0,
    personal: phone.numberSource !== 'web' && !!phone.number?.startsWith('010'),
  });
  const { created } = await postMessage(deps.db, deps.redis, { userId: job.userId, role: 'pickle', kind: 'text', body: { text, fromCall: job.phoneCallId, record }, clientId });
  if (created) await deps.push.sendNotice?.(job.userId, { type: 'phone', phoneCallId: job.phoneCallId, title: REAL_PHONE_TITLE, body: push }, { chatPost: true });
}
