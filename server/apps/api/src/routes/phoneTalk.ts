// 받은 전화의 대본 `/script` 와 주인 답 `/answer`(명세 07 §8·§13, #519).
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { pendingActions, phoneBlocks, phoneCalls, phoneQuestions, type DbExecutor } from '@pickle/db';
import { answerPhoneQuestion, closeSamePhoneCards, insertPhoneCallCard, insertPhoneRedial, carriedPhone, phoneAnsweringKey, phoneScriptKey, publishEnvelope, publishEvent, type Envelope } from '@pickle/events';
import { asksForSecret, asPhoneAnswer, checkPhoneNumber, isSecretFact, maskCardNumbers, PHONE_AGREE_ANSWER, PHONE_SCRIPTS, PHONE_UNAVAILABLE_TEXT, phoneBlockedText, REAL_PHONE_LIMITS, type PhoneCallStatus, type PhoneScript, type PhoneTerms } from '@pickle/protocol';
import { logErrorKind, foreignAnswer } from '@pickle/agent';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ANSWER_MAX = 500;
const DISCLOSE_MAX = 5;
const DISCLOSE_ITEM_MAX = 40;
const SCRIPT_TTL_SECONDS = 10 * 60;
const ANSWERING_TTL_SECONDS = 30;
export const RECALL_BODY = '연습 전화는 끝났어요. 이 답으로 연습 전화를 다시 걸까요?';

const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
const gone = () => new ApiError(409, 'phone_ended', '이미 끝난 전화예요');

export function registerPhoneTalkRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now } = ctx;
  const auth = requireAuth(ctx);
  const mine = (userId: string, id: string) => and(eq(phoneCalls.id, id), eq(phoneCalls.userId, userId), isNull(phoneCalls.deletedAt));

  /** 실제 전화의 늦은 답: 답을 반영한 새 확인 카드를 올린다. 걸지 않는다(명세 14 §8.5). */
  async function redialWithAnswer(tx: DbExecutor, o: { userId: string; phone: typeof phoneCalls.$inferSelect; questionId: string; text: string; at: Date; envs: Envelope[] }) {
    const { phone } = o;
    if (ctx.calls.phoneLine !== 'sip') throw notFound();
    if (phone.numberSource === 'phonebook' && !phone.phonebookEntryId) throw new ApiError(409, 'blocked_number', '번호를 적어 주세요.');
    const checked = checkPhoneNumber(phone.number ?? '', phone.numberSource ?? 'user', ctx.calls.phoneSip?.number);
    if (!checked.ok) throw new ApiError(409, 'blocked_number', phoneBlockedText(checked.reason, checked.number));
    const [blocked] = phone.numberHash ? await tx.select().from(phoneBlocks).where(eq(phoneBlocks.numberHash, phone.numberHash)).limit(1) : [];
    if (blocked) throw new ApiError(409, 'blocked_number', phoneBlockedText('opted_out'));
    const [action] = await tx
      .select({ payload: pendingActions.payload })
      .from(pendingActions)
      .where(and(eq(pendingActions.userId, o.userId), sql`${pendingActions.payload}->>'phoneQuestionId' = ${o.questionId}`))
      .limit(1);
    const proposed = o.text === PHONE_AGREE_ANSWER ? (action?.payload as { proposed?: PhoneTerms } | undefined)?.proposed : undefined;
    const again = await insertPhoneRedial(tx, { userId: o.userId, phone, answer: o.text, proposed, at: o.at });
    o.envs.push(...again.envs);
    return { envs: o.envs, changed: { phoneCallId: again.phoneCallId, status: 'awaiting_approval' as const } };
  }

  /**
   * 통화에서 말할 답. 영어·일본어로 적은 답은 한국어로 옮긴다. 실제 전화의 답도 광고·괴롭힘을 막으며(명세 14 §6.3),
   * 옮기거나 분류하지 못하면 받지 않는다.
   */
  async function spokenAnswer(userId: string, id: string, questionId: string, answer: string, at: Date): Promise<string> {
    // 「그렇게 해요」는 서버가 보인 값에 대한 동의다.
    if (answer === PHONE_AGREE_ANSWER) return answer;
    const [phone] = await db.select().from(phoneCalls).where(mine(userId, id));
    if (!phone || phone.practice) return answer;
    const [question] = await db.select({ question: phoneQuestions.question, answeredAt: phoneQuestions.answeredAt, createdAt: phoneQuestions.createdAt }).from(phoneQuestions).where(and(eq(phoneQuestions.id, questionId), eq(phoneQuestions.phoneCallId, id)));
    if (!question || question.answeredAt) return answer;
    // 시한은 답이 들어온 시각으로 잰다. 검사하는 동안 음성 에이전트가 기다린다.
    if (at.getTime() - question.createdAt.getTime() < REAL_PHONE_LIMITS.ownerAnswerMs) await redis.set(phoneAnsweringKey(id), questionId, 'EX', ANSWERING_TTL_SECONDS);
    let text = answer;
    let allowed: boolean;
    try {
      if (foreignAnswer(answer)) text = [...maskCardNumbers(await ctx.phoneKorean(userId, { question: question.question, said: answer }))].slice(0, ANSWER_MAX).join('');
      allowed = await ctx.phoneContent(userId, { kind: phone.kind, contact: phone.label, purpose: phone.purpose, terms: phone.terms, existing: phone.existing, disclose: phone.disclose, answer: text });
    } catch (e) {
      logErrorKind('phone_content_unchecked', { userId }, e);
      throw new ApiError(503, 'phone_unavailable', PHONE_UNAVAILABLE_TEXT);
    }
    if (!allowed) throw new ApiError(409, 'blocked_content', phoneBlockedText('abuse'));
    return text;
  }

  function saveAnswer(userId: string, id: string, questionId: string, raw: string, own: string, text: string, at: Date): Promise<{ envs: Envelope[]; changed: { phoneCallId: string; status: PhoneCallStatus } }> {
    return db.transaction(async (tx) => {
      const [phone] = await tx.select().from(phoneCalls).where(mine(userId, id)).for('update');
      if (!phone) throw notFound();
      const [question] = await tx
        .select()
        .from(phoneQuestions)
        .where(and(eq(phoneQuestions.id, questionId), eq(phoneQuestions.phoneCallId, id)))
        .for('update');
      if (!question) throw notFound();
      if (question.answeredAt) throw new ApiError(409, 'answered', '이미 답했어요');
      const inTime = question.status === 'open' && phone.status === 'waiting_owner';
      // 실제 전화의 질문 카드는 24시간 남는다(명세 14 §8.5).
      if (!inTime && !phone.practice && (question.status !== 'open' || at.getTime() - question.createdAt.getTime() >= REAL_PHONE_LIMITS.questionCardMs)) throw gone();
      // 늦은 답은 상대에게 간 것처럼 보이지 않게 한다.
      const envs: Envelope[] = await answerPhoneQuestion(tx, { userId, questionId, text, own, at, delivered: inTime || !phone.practice });
      if (inTime) {
        await tx.update(phoneCalls).set({ status: 'active' }).where(eq(phoneCalls.id, id));
        return { envs, changed: { phoneCallId: id, status: 'active' as const } };
      }
      if (!phone.practice) return redialWithAnswer(tx, { userId, phone, questionId, text, at, envs });
      // 늦게 온 답: 다시 거는 것은 새 전화이고 카드 규칙과 하루 횟수를 따른다.
      const carried = own === raw && !asksForSecret(text) && !isSecretFact(text);
      const closed = await closeSamePhoneCards(tx, { userId, phone, now: at });
      envs.push(...closed.envs);
      const disclose = (closed.previous ?? phone).disclose as string[];
      const values = {
        label: phone.label,
        purpose: phone.purpose,
        terms: phone.terms as Record<string, never>,
        disclose: carried ? [...disclose, [...text].slice(0, DISCLOSE_ITEM_MAX).join('')].slice(-DISCLOSE_MAX) : disclose,
        secrets: (closed.previous ?? phone).secrets.map(({ id, label }) => ({ id, label })),
      };
      const [again] = await tx
        .insert(phoneCalls)
        .values({ ...carriedPhone(phone), ...values, userId, status: 'awaiting_approval', createdAt: at })
        .returning({ id: phoneCalls.id });
      envs.push(...(await insertPhoneCallCard(tx, { userId, phoneCallId: again!.id, values, now: at, body: RECALL_BODY, ...(phone.phonebookEntryId ? { phonebookId: phone.phonebookEntryId } : {}) })));
      return { envs, changed: { phoneCallId: again!.id, status: 'awaiting_approval' as const } };
    });
  }

  type Handler = (req: FastifyRequest, userId: string, id: string) => Promise<void>;
  function route(url: string, handle: Handler): void {
    app.post(url, { preHandler: auth }, async (req: FastifyRequest, reply: FastifyReply) => {
      try {
        const { id } = req.params as { id: string };
        if (!UUID.test(id)) throw notFound();
        await handle(req, req.auth!.userId, id);
        return reply.status(204).send();
      } catch (e) {
        if (e instanceof ApiError) return sendError(reply, e);
        throw e;
      }
    });
  }

  route('/v1/phone-calls/:id/script', async (req, userId, id) => {
    const script = (req.body as { script?: unknown } | null)?.script;
    if (!PHONE_SCRIPTS.includes(script as PhoneScript)) throw invalid();
    const [phone] = await db.select({ status: phoneCalls.status }).from(phoneCalls).where(mine(userId, id));
    if (!phone) throw notFound();
    if (phone.status !== 'active' && phone.status !== 'waiting_owner') throw gone();
    const first = await redis.set(phoneScriptKey(id), script as string, 'EX', SCRIPT_TTL_SECONDS, 'NX');
    if (!first) throw new ApiError(409, 'script_chosen', '대본을 이미 골랐어요');
    // 음성 에이전트가 이 알림에 대본을 읽는다.
    await publishEvent(db, redis, userId, 'phone.changed', { phoneCallId: id, status: phone.status });
  });

  route('/v1/phone-calls/:id/answer', async (req, userId, id) => {
    const body = (req.body ?? {}) as { questionId?: unknown; text?: unknown };
    const questionId = body.questionId;
    const raw = typeof body.text === 'string' ? body.text.trim() : '';
    if (typeof questionId !== 'string' || !UUID.test(questionId) || !raw || raw.length > ANSWER_MAX) throw invalid();
    const own = maskCardNumbers(asPhoneAnswer(raw));
    const at = new Date(now());
    // 검사·저장이 끝나면 되든 안 되든 「받는 중」을 푼다.
    let done: { envs: Envelope[]; changed: { phoneCallId: string; status: PhoneCallStatus } };
    try {
      done = await saveAnswer(userId, id, questionId, raw, own, await spokenAnswer(userId, id, questionId, own, at), at);
    } finally {
      await redis.del(phoneAnsweringKey(id));
    }
    for (const env of done.envs) await publishEnvelope(redis, userId, env);
    await publishEvent(db, redis, userId, 'phone.changed', done.changed);
  });
}
