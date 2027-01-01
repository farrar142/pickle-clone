// 용건·질문 답·확인 답·약속 취소(명세 05 §11). 남의 것은 404 이고, 응답에 상대의 사용자 id·인용·질문·답을 넣지 않는다.
import { and, asc, desc, eq, or } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { contacts, peerErrands, peerMessages, peerProposals, peerQuestions } from '@pickle/db';
import { answerProposal, answerQuestion, cancelAppointment, cancelErrand, peerNameOf, peerOutcome, proposalRows, proposalStatusFor, type OwnerResult } from '@pickle/events';
import { asksForSecret, localeOf, localize, maskCardNumbers, SAY_MAX, type Locale, type ErrandDetailDto, type ErrandSummaryDto, type ProposalDto } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Errand = typeof peerErrands.$inferSelect;

const notFound = (reply: FastifyReply) => sendError(reply, new ApiError(404, 'not_found', '찾을 수 없어요.'));
const invalid = (reply: FastifyReply) => sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
const answered = (reply: FastifyReply, r: OwnerResult) => {
  if (r.result === 'ok') return reply.status(204).send();
  if (r.result === 'not_found') return notFound(reply);
  return sendError(reply, new ApiError(409, 'conflict', '이미 바뀌었어요.'));
};
/** 말하는 쪽에 들어가는 주인의 글(답·거절하며 덧붙인 말)에 비밀로 보이는 것이 있는지(명세 §7). */
const secretLike = (text: string) => asksForSecret(text) || maskCardNumbers(text) !== text;
const secretRefused = (reply: FastifyReply) => sendError(reply, new ApiError(400, 'secret', '비밀번호·번호는 보낼 수 없어요.'));

/** 전하지 않는 용건(차단당한 쪽이 연 것)은 응답자에게 없는 것이다. */
const visibleTo = (e: Errand, userId: string) =>
  e.requesterId === userId ? !e.requesterDeletedAt : e.responderId === userId && !e.noRedeliver && !e.responderDeletedAt;

/** 약속의 줄 이름만 옮긴다. 값은 앱이 해석하고, 부탁의 줄은 모델이 쓴 글이다. */
const shownRows = (p: Parameters<typeof proposalRows>[0], locale: Locale) =>
  p.kind === 'appointment' ? proposalRows(p).map((r) => ({ ...r, label: localize(locale, r.label) })) : proposalRows(p);

export function registerPeerRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const auth = { preHandler: requireAuth(ctx) };

  const firstLine = async (e: Errand, userId: string): Promise<string> => {
    if (e.requesterId === userId) return e.quote;
    const [m] = await db.select({ text: peerMessages.text }).from(peerMessages).where(eq(peerMessages.errandId, e.id)).orderBy(asc(peerMessages.n)).limit(1);
    return m?.text ?? '';
  };
  const ending = async (e: Errand, userId: string, locale: Locale): Promise<Pick<ErrandSummaryDto, 'appointmentCancelled' | 'outcomeText' | 'outcomeKind'>> => {
    const side = e.requesterId === userId ? 'requester' : 'responder';
    const [p] = await db.select().from(peerProposals).where(eq(peerProposals.errandId, e.id)).orderBy(desc(peerProposals.version)).limit(1);
    const proposal = p ? { kind: p.kind, status: proposalStatusFor(p, userId, side), myAnswer: side === 'requester' ? p.requesterAnswer : p.responderAnswer } : null;
    const outcome = peerOutcome({ side, closedReason: e.closedReason, proposal });
    return {
      ...(e.closedReason === 'agreed' && proposal?.kind === 'appointment' && proposal.status === 'cancelled' ? { appointmentCancelled: true } : {}),
      ...(outcome ? { outcomeText: localize(locale, outcome.text), outcomeKind: outcome.kind } : {}),
    };
  };
  /** 이 사람이 지금 답할 질문이나 확인 카드가 있는지. */
  const asksMe = async (e: Errand, userId: string): Promise<boolean> => {
    const now = ctx.now();
    const [q] = await db.select({ expiresAt: peerQuestions.expiresAt }).from(peerQuestions).where(and(eq(peerQuestions.errandId, e.id), eq(peerQuestions.userId, userId), eq(peerQuestions.status, 'open')));
    if (q && q.expiresAt.getTime() > now) return true;
    const [p] = await db.select().from(peerProposals).where(eq(peerProposals.errandId, e.id)).orderBy(desc(peerProposals.version)).limit(1);
    if (!p || p.status !== 'open' || p.expiresAt.getTime() <= now || (p.kind === 'action' && p.targetUserId !== userId)) return false;
    return (e.requesterId === userId ? p.requesterAnswer : p.responderAnswer) === null;
  };
  const summary = async (e: Errand, userId: string, locale: Locale): Promise<ErrandSummaryDto> => ({
    id: e.id,
    firstLine: await firstLine(e, userId),
    // 상대의 답을 기다리는 것은 내게는 진행 중이다.
    state: e.state === 'waiting_owner' && !(await asksMe(e, userId)) ? 'active' : e.state,
    closedReason: e.closedReason,
    ...(e.state === 'closed' ? await ending(e, userId, locale) : {}),
    createdAt: e.createdAt.toISOString(),
  });

  app.get('/v1/contacts/:id/errands', auth, async (req, reply) => {
    const { id: contactId } = req.params as { id: string };
    const userId = req.auth!.userId;
    const [c] = UUID.test(contactId) ? await db.select({ peer: contacts.peerUserId }).from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.userId, userId))) : [];
    if (!c) return notFound(reply);
    const rows = await db
      .select()
      .from(peerErrands)
      .where(or(and(eq(peerErrands.requesterId, userId), eq(peerErrands.responderId, c.peer)), and(eq(peerErrands.requesterId, c.peer), eq(peerErrands.responderId, userId))))
      .orderBy(desc(peerErrands.createdAt));
    return { errands: await Promise.all(rows.filter((e) => visibleTo(e, userId)).map((e) => summary(e, userId, localeOf(req.headers['accept-language'])))) };
  });

  app.get('/v1/peer/errands/:id', auth, async (req, reply) => {
    const { id } = req.params as { id: string };
    const userId = req.auth!.userId;
    const [e] = UUID.test(id) ? await db.select().from(peerErrands).where(eq(peerErrands.id, id)) : [];
    if (!e || !visibleTo(e, userId)) return notFound(reply);
    const mine = e.requesterId === userId;
    const messages = await db.select().from(peerMessages).where(eq(peerMessages.errandId, id)).orderBy(asc(peerMessages.n));
    const [question] = await db
      .select()
      .from(peerQuestions)
      .where(and(eq(peerQuestions.errandId, id), eq(peerQuestions.userId, userId), eq(peerQuestions.status, 'open')));
    const proposals = await db.select().from(peerProposals).where(eq(peerProposals.errandId, id)).orderBy(asc(peerProposals.version));
    const now = ctx.now();
    // 응답자가 끝내면 요청자에게 결과 알림이 간다. 요청자가 끝낼 때는 승인해 둔 약속이 깨지는 상대에게만 간다(worker 의 syncPeerCards).
    const last = proposals.at(-1);
    const stopNotifies = !mine || (last?.kind === 'appointment' && last.status === 'open' && last.responderAnswer === 'approve');
    const [known] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, userId), eq(contacts.peerUserId, mine ? e.responderId : e.requesterId)));
    const out: ErrandDetailDto = {
      ...(known ? { contactId: known.id } : {}),
      ...(e.state === 'closed' ? {} : { stopNotifies }),
      ...(await summary(e, userId, localeOf(req.headers['accept-language']))),
      contactName: await peerNameOf(db, userId, mine ? e.responderId : e.requesterId),
      messages: messages.map((m) => ({ n: m.n, mine: m.senderId === userId, text: m.text, at: m.createdAt.toISOString() })),
      question: question && question.expiresAt.getTime() > now ? { id: question.id, question: question.question, expiresAt: question.expiresAt.toISOString() } : null,
      proposals: proposals
        // 부탁은 해 줄 사람에게만 보인다(명세 §5).
        .filter((p) => p.kind === 'appointment' || p.targetUserId === userId)
        .map((p): ProposalDto => {
          const hidden = mine ? p.requesterHiddenAt : p.responderHiddenAt;
          return {
            id: p.id,
            version: p.version,
            kind: p.kind,
            rows: shownRows(p, localeOf(req.headers['accept-language'])),
            myAnswer: mine ? p.requesterAnswer : p.responderAnswer,
            status: proposalStatusFor(p, userId, mine ? 'requester' : 'responder'),
            cancellable: p.kind === 'appointment' && p.status === 'agreed' && !hidden,
          };
        }),
    };
    return out;
  });

  app.post('/v1/peer/errands/:id/cancel', auth, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) return notFound(reply);
    return answered(reply, await cancelErrand(ctx.peer, req.auth!.userId, id));
  });

  app.post('/v1/peer/proposals/:id/answer', auth, async (req, reply) => {
    const { id } = req.params as { id: string };
    const { version, approve, text } = (req.body ?? {}) as { version?: unknown; approve?: unknown; text?: unknown };
    if (!Number.isInteger(version) || typeof approve !== 'boolean' || (text !== undefined && text !== null && (typeof text !== 'string' || text.length > SAY_MAX))) return invalid(reply);
    if (typeof text === 'string' && secretLike(text)) return secretRefused(reply);
    if (!UUID.test(id)) return notFound(reply);
    return answered(reply, await answerProposal(ctx.peer, req.auth!.userId, id, { version: version as number, approve, ...(typeof text === 'string' ? { text } : {}) }));
  });

  app.post('/v1/peer/proposals/:id/cancel', auth, async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) return notFound(reply);
    return answered(reply, await cancelAppointment(ctx.peer, req.auth!.userId, id));
  });

  app.post('/v1/peer/questions/:id/answer', auth, async (req, reply) => {
    const { id } = req.params as { id: string };
    const text = (req.body as { text?: unknown } | null)?.text;
    if (text !== null && (typeof text !== 'string' || !text.trim() || text.length > SAY_MAX)) return invalid(reply);
    if (text !== null && secretLike(text)) return secretRefused(reply);
    if (!UUID.test(id)) return notFound(reply);
    return answered(reply, await answerQuestion(ctx.peer, req.auth!.userId, id, text));
  });
}
