// 통화가 주인의 답을 기다리는 동안 온 채팅(명세 14 §8.4). 질문 카드의 답과 같은 길로 전한다.
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { pendingActions, phoneCalls, phoneQuestions } from '@pickle/db';
import { foreignAnswer, isPlainAgreement, logErrorKind, phoneAnswerKorean, phoneAnswerVerdict, phoneContentAllowed, type ModelRouter, type PhoneAnswerVerdict } from '@pickle/agent';
import { answerPhoneQuestion, phoneAnsweringKey, publishEnvelope, publishEvent } from '@pickle/events';
import { asPhoneAnswer, maskCardNumbers, PHONE_AGREE_ANSWER, PHONE_UNAVAILABLE_TEXT, phoneBlockedText } from '@pickle/protocol';
import type { ChatDeps } from './chat.js';

const ANSWER_MAX = 500;
/** 판정하는 동안 음성 에이전트가 기다리는 표시의 수명. */
const ANSWERING_TTL_SECONDS = 30;
const TOO_LATE_TEXT = '답할 시간이 지나 통화에 전하지 못했어요. 질문 카드에서 답해 주세요.';

export interface PhoneChatReply {
  text: string;
  /** 모델 이력에 싣는 줄. 물음에는 상대의 말에서 나온 글이 있어 화면 글을 싣지 않는다. */
  modelText: string;
}

/** 답을 기다리는 통화가 없거나 [said] 가 물음과 관계없으면 null(평소 차례). 아니면 [said] 를 그 물음의 답으로 보고 채팅에 낼 글을 돌려준다. */
export async function answerWaitingPhone({ db, redis }: ChatDeps, o: { userId: string; said: string; router: ModelRouter; now: Date }): Promise<PhoneChatReply | null> {
  const said = maskCardNumbers(o.said.trim()).slice(0, ANSWER_MAX);
  if (!said) return null;
  const [waiting] = await db
    .select({ phone: phoneCalls, questionId: phoneQuestions.id, question: phoneQuestions.question })
    .from(phoneQuestions)
    .innerJoin(phoneCalls, eq(phoneQuestions.phoneCallId, phoneCalls.id))
    .where(and(eq(phoneCalls.userId, o.userId), eq(phoneCalls.status, 'waiting_owner'), isNull(phoneCalls.deletedAt), eq(phoneQuestions.status, 'open')))
    .orderBy(desc(phoneQuestions.createdAt))
    .limit(1);
  if (!waiting) return null;
  const { phone, questionId, question } = waiting;
  const reply = (text: string, what: string): PhoneChatReply => ({ text, modelText: `[기록] 전화 통화 중 물음 · ${what}` });
  const [action] = await db
    .select({ payload: pendingActions.payload })
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, o.userId), sql`${pendingActions.payload}->>'phoneQuestionId' = ${questionId}`))
    .limit(1);
  const proposed = !!(action?.payload as { proposed?: unknown } | undefined)?.proposed;

  await redis.set(phoneAnsweringKey(phone.id), questionId, 'EX', ANSWERING_TTL_SECONDS);
  try {
    let verdict: PhoneAnswerVerdict = 'agree';
    if (asPhoneAnswer(said) !== PHONE_AGREE_ANSWER) {
      verdict = await phoneAnswerVerdict(o.router, { question, proposed, said }).catch((e: unknown) => {
        logErrorKind('phone_answer_unjudged', { userId: o.userId }, e);
        return 'unclear' as const;
      });
    }
    if (verdict === 'unrelated') return null;
    if (verdict === 'agree' && proposed && !isPlainAgreement(said)) verdict = 'unclear';
    let text = verdict === 'agree' && proposed ? PHONE_AGREE_ANSWER : asPhoneAnswer(said);
    if (verdict === 'unclear' && text !== PHONE_AGREE_ANSWER) return reply(`지금 통화에서 이걸 묻고 있어요. 어떻게 답할까요?\n${question}`, '답을 다시 물음');

    // 영어·일본어로 적은 답은 상대에게 말할 한국어로 옮긴다.
    const own = text;
    if (text !== PHONE_AGREE_ANSWER && !phone.practice && foreignAnswer(text)) {
      try {
        text = maskCardNumbers(await phoneAnswerKorean(o.router, { question, said: text })).slice(0, ANSWER_MAX);
      } catch (e) {
        logErrorKind('phone_answer_untranslated', { userId: o.userId }, e);
        return reply(PHONE_UNAVAILABLE_TEXT, '답을 전하지 못함');
      }
    }

    // 「그렇게 해요」는 서버가 보인 값에 대한 동의다. 나머지 답은 단추의 답처럼 내용을 검사한다.
    if (text !== PHONE_AGREE_ANSWER && !phone.practice) {
      let allowed: boolean;
      try {
        allowed = await phoneContentAllowed(o.router, { kind: phone.kind, contact: phone.label, purpose: phone.purpose, terms: phone.terms, existing: phone.existing, disclose: phone.disclose, answer: text });
      } catch (e) {
        logErrorKind('phone_content_unchecked', { userId: o.userId }, e);
        return reply(PHONE_UNAVAILABLE_TEXT, '답을 전하지 못함');
      }
      if (!allowed) return reply(phoneBlockedText('abuse'), '답을 전하지 않음');
    }

    const envs = await db.transaction(async (tx) => {
      const [now] = await tx.select({ status: phoneCalls.status }).from(phoneCalls).where(eq(phoneCalls.id, phone.id)).for('update');
      const [open] = await tx.select({ status: phoneQuestions.status }).from(phoneQuestions).where(eq(phoneQuestions.id, questionId)).for('update');
      if (now?.status !== 'waiting_owner' || open?.status !== 'open') return null;
      const patched = await answerPhoneQuestion(tx, { userId: o.userId, questionId, text, own, at: o.now, delivered: true });
      await tx.update(phoneCalls).set({ status: 'active' }).where(eq(phoneCalls.id, phone.id));
      return patched;
    });
    if (!envs) return reply(TOO_LATE_TEXT, '답할 시간이 지남');
    for (const env of envs) await publishEnvelope(redis, o.userId, env);
    await publishEvent(db, redis, o.userId, 'phone.changed', { phoneCallId: phone.id, status: 'active' });
    // 옮긴 답은 무엇이라고 전했는지 보인다.
    return reply(text === PHONE_AGREE_ANSWER || text !== own ? `통화에서 「${text}」라고 전할게요.` : '그 답을 통화에서 전할게요.', '답을 전달 중');
  } finally {
    await redis.del(phoneAnsweringKey(phone.id));
  }
}
