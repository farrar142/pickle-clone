// 받은 전화의 대본 `/script` 와 주인 답 `/answer`(명세 07 §8·§13, #519).
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { pendingActions, phoneBlocks, phoneCalls, phoneQuestions, type DbExecutor } from '@pickle/db';
import { insertPhoneCallCard, insertRealPhoneCallCard, patchPhoneQuestionCard, phoneScriptKey, publishEnvelope, publishEvent, type Envelope } from '@pickle/events';
import { asksForSecret, checkPhoneNumber, isSecretFact, maskCardNumbers, maskNumberLike, PHONE_SCRIPTS, PHONE_UNAVAILABLE_TEXT, phoneBlockedText, REAL_PHONE_LIMITS, type PatchOp, type PhoneScript, type PhoneTerms } from '@pickle/protocol';
import { logErrorKind } from '@pickle/agent';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ANSWER_MAX = 500;
const DISCLOSE_MAX = 5;
const DISCLOSE_ITEM_MAX = 40;
const SCRIPT_TTL_SECONDS = 10 * 60;
export const RECALL_BODY = '연습 전화는 끝났어요. 이 답으로 연습 전화를 다시 걸까요?';
/** 질문 카드의 이 답은 상대의 제안을 병합한 값을 조건으로 한다(음성 에이전트와 같은 글). */
const AGREE_ANSWER = '그렇게 해요';
const ANSWERED_TEXT = '답했어요';
const UNDELIVERED_TEXT = '상대에게 전하지 못했어요';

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
    const checked = checkPhoneNumber(phone.number ?? '', phone.numberSource ?? 'user', ctx.calls.phoneSip?.number);
    if (!checked.ok) throw new ApiError(409, 'blocked_number', phoneBlockedText(checked.reason, checked.number));
    const [blocked] = phone.numberHash ? await tx.select().from(phoneBlocks).where(eq(phoneBlocks.numberHash, phone.numberHash)).limit(1) : [];
    if (blocked) throw new ApiError(409, 'blocked_number', phoneBlockedText('opted_out'));
    const [action] = await tx
      .select({ payload: pendingActions.payload })
      .from(pendingActions)
      .where(and(eq(pendingActions.userId, o.userId), sql`${pendingActions.payload}->>'phoneQuestionId' = ${o.questionId}`))
      .limit(1);
    const proposed = o.text === AGREE_ANSWER ? (action?.payload as { proposed?: PhoneTerms } | undefined)?.proposed : undefined;
    const disclose = phone.disclose as string[];
    const added = [...maskNumberLike(o.text)].slice(0, DISCLOSE_ITEM_MAX).join('');
    const carried = !proposed && !asksForSecret(o.text) && !isSecretFact(o.text);
    const [again] = await tx
      .insert(phoneCalls)
      .values({
        userId: o.userId,
        contactId: phone.contactId,
        practice: false,
        kind: phone.kind,
        label: phone.label,
        purpose: phone.purpose,
        existing: phone.existing,
        terms: proposed ?? phone.terms,
        disclose: carried ? [...disclose, added].slice(-DISCLOSE_MAX) : disclose,
        shareNumber: phone.shareNumber,
        number: phone.number,
        numberSource: phone.numberSource,
        sourceUrl: phone.sourceUrl,
        sourceTitle: phone.sourceTitle,
        numberHash: phone.numberHash,
        status: 'awaiting_approval',
        createdAt: o.at,
      })
      .returning({ id: phoneCalls.id });
    o.envs.push(...(await insertRealPhoneCallCard(tx, { userId: o.userId, phoneCallId: again!.id, now: o.at })));
    return { envs: o.envs, changed: { phoneCallId: again!.id, status: 'awaiting_approval' as const } };
  }

  /** 실제 전화의 답도 광고·괴롭힘을 막는다(명세 14 §6.3). 분류하지 못하면 받지 않는다. */
  async function refuseContent(userId: string, id: string, questionId: string, answer: string): Promise<void> {
    // 「그렇게 해요」는 서버가 보인 값에 대한 동의다.
    if (answer === AGREE_ANSWER) return;
    const [phone] = await db.select().from(phoneCalls).where(mine(userId, id));
    if (!phone || phone.practice) return;
    const [question] = await db.select({ answeredAt: phoneQuestions.answeredAt }).from(phoneQuestions).where(and(eq(phoneQuestions.id, questionId), eq(phoneQuestions.phoneCallId, id)));
    if (!question || question.answeredAt) return;
    let allowed: boolean;
    try {
      allowed = await ctx.phoneContent(userId, { kind: phone.kind, contact: phone.label, purpose: phone.purpose, terms: phone.terms, existing: phone.existing, disclose: phone.disclose, answer });
    } catch (e) {
      logErrorKind('phone_content_unchecked', { userId }, e);
      throw new ApiError(503, 'phone_unavailable', PHONE_UNAVAILABLE_TEXT);
    }
    if (!allowed) throw new ApiError(409, 'blocked_content', phoneBlockedText('abuse'));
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
    const text = maskCardNumbers(raw);
    await refuseContent(userId, id, questionId, text);
    const at = new Date(now());

    const done = await db.transaction(async (tx) => {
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
      await tx.update(phoneQuestions).set({ status: 'answered', answer: text, answeredAt: at }).where(eq(phoneQuestions.id, questionId));
      const ops: PatchOp[] = [
        // 늦은 답은 상대에게 간 것처럼 보이지 않게 한다.
        { op: 'replace', path: '/status', value: inTime || !phone.practice ? 'answered' : 'expired' },
        { op: 'replace', path: '/doneText', value: `${inTime || !phone.practice ? ANSWERED_TEXT : UNDELIVERED_TEXT}\n내 답: ${text}` },
      ];
      const envs: Envelope[] = await patchPhoneQuestionCard(tx, { userId, questionId, ops });
      if (inTime) {
        await tx.update(phoneCalls).set({ status: 'active' }).where(eq(phoneCalls.id, id));
        return { envs, changed: { phoneCallId: id, status: 'active' as const } };
      }
      if (!phone.practice) return redialWithAnswer(tx, { userId, phone, questionId, text, at, envs });
      // 늦게 온 답: 다시 거는 것은 새 전화이고 카드 규칙과 하루 횟수를 따른다.
      const carried = text === raw && !asksForSecret(text) && !isSecretFact(text);
      const disclose = phone.disclose as string[];
      const values = {
        label: phone.label,
        purpose: phone.purpose,
        terms: phone.terms as Record<string, never>,
        disclose: carried ? [...disclose, [...text].slice(0, DISCLOSE_ITEM_MAX).join('')].slice(-DISCLOSE_MAX) : disclose,
      };
      const [again] = await tx
        .insert(phoneCalls)
        .values({ ...values, userId, contactId: phone.contactId, status: 'awaiting_approval', createdAt: at })
        .returning({ id: phoneCalls.id });
      envs.push(...(await insertPhoneCallCard(tx, { userId, phoneCallId: again!.id, values, now: at, body: RECALL_BODY })));
      return { envs, changed: { phoneCallId: again!.id, status: 'awaiting_approval' as const } };
    });
    for (const env of done.envs) await publishEnvelope(redis, userId, env);
    await publishEvent(db, redis, userId, 'phone.changed', done.changed);
  });
}
