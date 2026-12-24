// 받은 전화의 대본 `/script` 와 주인 답 `/answer`(명세 07 §8·§13, #519).
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { phoneCalls, phoneQuestions } from '@pickle/db';
import { insertPhoneCallCard, patchPhoneQuestionCard, phoneScriptKey, publishEnvelope, publishEvent, type Envelope } from '@pickle/events';
import { asksForSecret, isSecretFact, maskCardNumbers, PHONE_SCRIPTS, type PatchOp, type PhoneScript } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ANSWER_MAX = 500;
const DISCLOSE_MAX = 5;
const DISCLOSE_ITEM_MAX = 40;
const SCRIPT_TTL_SECONDS = 10 * 60;
export const RECALL_BODY = '연습 전화는 끝났어요. 이 답으로 연습 전화를 다시 걸까요?';
const ANSWERED_TEXT = '답했어요';
const UNDELIVERED_TEXT = '상대에게 전하지 못했어요';

const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
const gone = () => new ApiError(409, 'phone_ended', '이미 끝난 전화예요');

export function registerPhoneTalkRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now } = ctx;
  const auth = requireAuth(ctx);
  const mine = (userId: string, id: string) => and(eq(phoneCalls.id, id), eq(phoneCalls.userId, userId), isNull(phoneCalls.deletedAt));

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
      await tx.update(phoneQuestions).set({ status: 'answered', answer: text, answeredAt: at }).where(eq(phoneQuestions.id, questionId));
      const ops: PatchOp[] = [
        // 늦은 답은 상대에게 간 것처럼 보이지 않게 한다.
        { op: 'replace', path: '/status', value: inTime ? 'answered' : 'expired' },
        { op: 'replace', path: '/doneText', value: `${inTime ? ANSWERED_TEXT : UNDELIVERED_TEXT}\n내 답: ${text}` },
      ];
      const envs: Envelope[] = await patchPhoneQuestionCard(tx, { userId, questionId, ops });
      if (inTime) {
        await tx.update(phoneCalls).set({ status: 'active' }).where(eq(phoneCalls.id, id));
        return { envs, changed: { phoneCallId: id, status: 'active' as const } };
      }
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
