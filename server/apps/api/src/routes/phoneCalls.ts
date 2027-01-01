// 전화 `/v1/phone-calls` 의 목록·말·이름·삭제·끊기·다시 걸기·받기·거절(명세 07 §13, 명세 14 §14). 받기·거절은 연습 전화만.
// 모든 조회·갱신은 `user_id` 로 가려 남의 전화는 없는 것(404)이다.
import { and, asc, desc, eq, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { calls, pendingActions, phoneBlocks, phoneCalls, phoneInbound, phoneInboundLines, phoneLines, phoneQuestions, type DbExecutor } from '@pickle/db';
import { closeCall, closePhoneAction, eraseInbound, hangupInbound, insertPhoneCallCard, insertRealPhoneCallCard, expirePhoneQuestions, lockPhoneAction, patchPhoneQuestionCard, postMessageTx, publishEnvelope, publishEvent, shortMinutesWarning, type Envelope } from '@pickle/events';
import {
  checkPhoneNumber,
  formatPhoneNumber,
  isPracticePhone,
  phoneBlockedText,
  realPhoneHeardText,
  localeOf,
  localize,
  phonePurpose,
  phoneResultLabel,
  realPhoneResultText,
  realPhoneRows,
  type CallJoinResponse,
  type Locale,
  type PhoneCallDetail,
  type WirePhoneCall,
} from '@pickle/protocol';
import { userIdentity } from '@pickle/voice';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { answerRing } from '../phoneRing.js';
import { holdSession, signedOut } from '../callCut.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LIST_MAX = 100;
const TITLE_MAX = 40;

const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
const ENDED = new Set<Row['status']>(['completed', 'no_answer', 'declined', 'failed', 'cancelled']);

function detailRows(r: Row): PhoneCallDetail['rows'] {
  if (r.practice) return [];
  const rows = realPhoneRows({ kind: r.kind, purpose: r.purpose, terms: r.terms, existing: r.existing, disclose: r.disclose, leaveNumber: r.leaveNumber });
  return r.result ? [...rows, { label: '결과', value: [realPhoneResultText(r.kind, r.result), realPhoneHeardText(r.result)].filter(Boolean).join('\n'), ours: true }] : rows;
}

const inProgress = () => new ApiError(409, 'call_active', '통화 중에는 지울 수 없어요.');

type Row = typeof phoneCalls.$inferSelect;

/** 주인이 끊은 실제 전화의 채팅 글. 이미 끝났거나 걸기 전 카드면 null. */
function stoppedText(r: Row): string | null {
  if (r.status === 'scheduled' || r.status === 'queued') return `${r.label} · 직접 취소해 걸지 않았어요.`;
  if (r.status === 'calling' || r.status === 'dialing') return `${r.label} · 연결되기 전에 직접 끊었어요.`;
  if (r.status !== 'active' && r.status !== 'waiting_owner') return null;
  const unsure = r.kind === 'ask' || r.kind === 'tell' ? '' : ' 확정된 것으로 보지 말고 확인해 주세요.';
  return `${r.label} · 통화를 직접 끊었어요.${unsure}`;
}

const toWire = (r: Row, locale: Locale): WirePhoneCall => ({
  id: r.id,
  contactId: r.contactId,
  label: r.label,
  title: r.title,
  // `purpose` 는 응답 번역이 건드리지 않는 자리라 여기서 옮긴다.
  purpose: localize(locale, phonePurpose({ purpose: r.purpose, terms: r.terms ?? {} })),
  status: r.status,
  result: r.result,
  resultLabel: phoneResultLabel({ kind: r.kind, status: r.status, result: r.result, answered: !!r.answeredAt, busy: r.outcome === 'busy' }),
  practice: r.practice,
  archived: r.archivedAt !== null,
  number: r.number ? formatPhoneNumber(r.number) : null,
  source: r.numberSource ? { kind: r.numberSource, url: r.sourceUrl, title: r.sourceTitle } : null,
  scheduledAt: r.scheduledAt?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
  calledAt: r.calledAt?.toISOString() ?? null,
});

const inboundWire = ({ call, label, contactId }: { call: typeof phoneInbound.$inferSelect; label: string | null; contactId: string | null }): WirePhoneCall => ({
  id: call.id,
  contactId,
  label: label ?? '',
  title: null,
  purpose: '',
  status: 'completed',
  result: null,
  resultLabel: null,
  practice: false,
  archived: false,
  number: call.number ? formatPhoneNumber(call.number) : null,
  source: null,
  scheduledAt: null,
  createdAt: call.startedAt.toISOString(),
  calledAt: call.startedAt.toISOString(),
  inbound: true,
});

export function registerPhoneCallRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now, rooms } = ctx;
  const auth = requireAuth(ctx);
  const on = () => isPracticePhone(ctx.calls.phoneLine) && !!rooms;
  const changed = (userId: string, phoneCallId: string, status: string) => publishEvent(db, redis, userId, 'phone.changed', { phoneCallId, status });

  const mine = (userId: string, id: string) => and(eq(phoneCalls.id, id), eq(phoneCalls.userId, userId), isNull(phoneCalls.deletedAt));

  async function own(tx: DbExecutor, userId: string, id: string, lock = false): Promise<Row> {
    if (!UUID.test(id)) throw notFound();
    const query = tx.select().from(phoneCalls).where(mine(userId, id));
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw notFound();
    return row;
  }

  /** 이 번호에 다시 걸 수 없는 까닭. 걸 수 있거나 연습 전화면 null. */
  async function redialRefusal(phone: Row): Promise<string | null> {
    if (phone.practice) return null;
    // 연락처의 번호는 다시 걸기에 옮기지 않는다(명세 15 §6.3).
    if (phone.numberSource === 'phonebook') return '번호를 적어 주세요.';
    const checked = checkPhoneNumber(phone.number ?? '', phone.numberSource ?? 'user', ctx.calls.phoneSip?.number);
    if (!checked.ok) return phoneBlockedText(checked.reason, checked.number);
    const [refused] = phone.numberHash ? await db.select().from(phoneBlocks).where(eq(phoneBlocks.numberHash, phone.numberHash)).limit(1) : [];
    return refused ? phoneBlockedText('opted_out') : null;
  }

  /** 끝난 걸어 온 전화. 상대 이름은 대응한 발신의 것이다. */
  const inbound = (userId: string, id?: string) =>
    db
      .select({ call: phoneInbound, label: phoneCalls.label, contactId: phoneCalls.contactId })
      .from(phoneInbound)
      .leftJoin(phoneCalls, eq(phoneCalls.id, phoneInbound.phoneCallId))
      .where(and(eq(phoneInbound.userId, userId), isNotNull(phoneInbound.endedAt), ...(id ? [eq(phoneInbound.id, id)] : [])))
      .orderBy(desc(phoneInbound.startedAt))
      .limit(LIST_MAX);

  type Handler = (req: FastifyRequest, reply: FastifyReply, userId: string, id: string) => Promise<unknown>;

  function route(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, handle: Handler): void {
    app.route({
      method,
      url,
      preHandler: auth,
      handler: async (req, reply) => {
        try {
          return await handle(req, reply, req.auth!.userId, (req.params as { id?: string }).id ?? '');
        } catch (e) {
          if (e instanceof ApiError) return sendError(reply, e);
          throw e;
        }
      },
    });
  }

  route('GET', '/v1/phone-calls', async (req, _reply, userId) => {
    const rows = await db
      .select()
      .from(phoneCalls)
      // 카드에서 멈춘 것은 전화가 아니다.
      .where(and(eq(phoneCalls.userId, userId), isNull(phoneCalls.deletedAt), ne(phoneCalls.status, 'awaiting_approval'), or(ne(phoneCalls.status, 'cancelled'), isNotNull(phoneCalls.calledAt))))
      .orderBy(desc(sql`coalesce(${phoneCalls.calledAt}, ${phoneCalls.createdAt})`))
      .limit(LIST_MAX);
    const received = await inbound(userId);
    const all = [...rows.map((r) => toWire(r, localeOf(req.headers['accept-language']))), ...received.map(inboundWire)].sort((a, b) => (b.calledAt ?? b.createdAt).localeCompare(a.calledAt ?? a.createdAt));
    return { phoneCalls: all.slice(0, LIST_MAX) };
  });

  route('GET', '/v1/phone-calls/:id', async (req, _reply, userId, id): Promise<PhoneCallDetail> => {
    const [received] = UUID.test(id) ? await inbound(userId, id) : [];
    if (received) {
      const said = await db.select().from(phoneInboundLines).where(eq(phoneInboundLines.inboundId, id)).orderBy(asc(phoneInboundLines.seq));
      return { phoneCall: inboundWire(received), lines: said.map((l) => ({ seq: l.seq, speaker: l.speaker, text: l.text, createdAt: l.createdAt.toISOString() })), rows: [] };
    }
    const phone = await own(db, userId, id);
    const lines = await db.select().from(phoneLines).where(eq(phoneLines.phoneCallId, phone.id)).orderBy(asc(phoneLines.seq));
    return { phoneCall: toWire(phone, localeOf(req.headers['accept-language'])), lines: lines.map((l) => ({ seq: l.seq, speaker: l.speaker, text: l.text, createdAt: l.createdAt.toISOString() })), rows: detailRows(phone), redialBlocked: await redialRefusal(phone) };
  });

  route('PATCH', '/v1/phone-calls/:id', async (req, _reply, userId, id) => {
    const body = (req.body ?? {}) as { title?: unknown; archived?: unknown };
    const title = typeof body.title === 'string' ? body.title.trim() : body.title;
    if (title !== undefined && title !== null && (typeof title !== 'string' || [...title].length > TITLE_MAX)) throw invalid();
    if (body.archived !== undefined && typeof body.archived !== 'boolean') throw invalid();
    if (title === undefined && body.archived === undefined) throw invalid();
    await own(db, userId, id);
    const [row] = await db
      .update(phoneCalls)
      .set({ ...(title !== undefined ? { title: title || null } : {}), ...(body.archived !== undefined ? { archivedAt: body.archived ? new Date(now()) : null } : {}) })
      .where(mine(userId, id))
      .returning();
    if (!row) throw notFound();
    return toWire(row, localeOf(req.headers['accept-language']));
  });

  route('DELETE', '/v1/phone-calls/:id', async (_req, reply, userId, id) => {
    await own(db, userId, id);
    const at = new Date(now());
    let erased: string[] = [];
    const envs = await db.transaction(async (tx): Promise<Envelope[]> => {
      const action = await lockPhoneAction(tx, userId, id);
      const phone = await own(tx, userId, id, true);
      if (phone.status === 'calling' || phone.status === 'dialing' || phone.status === 'active' || phone.status === 'waiting_owner') throw inProgress();
      // 카드의 행에도 용건과 조건이 남아 있다.
      const closed = action ? await closePhoneAction(tx, { userId, action, state: action.state === 'open' ? 'dismissed' : (action.state as 'done' | 'failed' | 'dismissed' | 'expired'), statusText: '지웠어요', now: at, wipe: true }) : null;
      // 질문 카드에도 상대의 말에서 나온 글이 남아 있다.
      const asked = await tx.select({ id: phoneQuestions.id }).from(phoneQuestions).where(eq(phoneQuestions.phoneCallId, id));
      const blanked: Envelope[] = [];
      for (const q of asked) {
        blanked.push(...(await patchPhoneQuestionCard(tx, { userId, questionId: q.id, ops: [{ op: 'replace', path: '/question', value: '' }, { op: 'replace', path: '/status', value: 'expired' }, { op: 'replace', path: '/doneText', value: '지웠어요' }] })));
      }
      await tx.delete(phoneLines).where(eq(phoneLines.phoneCallId, id));
      // 이 전화에 대응한 걸어 온 전화도 번호와 글을 함께 지운다.
      erased = await eraseInbound(tx, userId, { phoneCallId: id });
      await tx.delete(phoneQuestions).where(eq(phoneQuestions.phoneCallId, id));
      await tx
        .update(phoneCalls)
        .set({ deletedAt: at, label: '', purpose: '', terms: {}, disclose: [], result: null, outcome: null, title: null,
          // `number_hash`·`dialed_at` 은 남긴다: 하루·번호별 통수는 지워도 맞아야 한다.
          number: null, sourceUrl: null, sourceTitle: null, existing: null, ...(phone.status === 'queued' || phone.status === 'scheduled' || phone.status === 'awaiting_approval' ? { status: 'cancelled' as const, endedAt: at } : {}) })
        .where(eq(phoneCalls.id, id));
      return [...(closed?.envs ?? []), ...blanked];
    });
    await hangupInbound({ db, redis, rooms }, erased, at.getTime());
    for (const env of envs) await publishEnvelope(redis, userId, env);
    await changed(userId, id, 'cancelled');
    return reply.status(204).send();
  });

  /** 주인이 끊기·걸기 전 취소. 끝난 전화에 다시 불러도 204. */
  route('POST', '/v1/phone-calls/:id/end', async (req, reply, userId, id) => {
    // 연결되기 전에 끝난 전화면 앱이 `{reason:'not_joined'}` 를 보낸다. 까닭이 없으면 주인이 끊은 것이다.
    const reason = (req.body as { reason?: unknown } | undefined)?.reason === 'not_joined' ? 'not_joined' : 'user';
    await own(db, userId, id);
    const at = new Date(now());
    const done = await db.transaction(async (tx) => {
      const action = await lockPhoneAction(tx, userId, id);
      const phone = await own(tx, userId, id, true);
      const card = action?.state === 'open' ? await closePhoneAction(tx, { userId, action, state: 'dismissed', statusText: '닫았어요', now: at }) : null;
      const before = !card?.cancelled && ['awaiting_approval', 'scheduled', 'queued', 'calling', 'dialing'].includes(phone.status);
      if (before) await tx.update(phoneCalls).set({ status: 'cancelled', endedAt: at }).where(eq(phoneCalls.id, id));
      const hangUp = ['calling', 'dialing', 'active', 'waiting_owner'].includes(phone.status);
      const envs: Envelope[] = card?.envs ?? [];
      // 직접 끊거나 취소한 실제 전화는 채팅에도 남기고, 남은 물음은 닫는다.
      const said = phone.practice || card?.cancelled ? null : stoppedText(phone);
      if (said) {
        const posted = await postMessageTx(tx, { userId, role: 'pickle', kind: 'text', body: { text: said, fromCall: id, record: `[기록] 전화 대행 · ${phone.label} · 직접 끊음` }, clientId: `phone-result:${id}` });
        if (posted.env) envs.push(posted.env);
        envs.push(...(await expirePhoneQuestions(tx, { userId, phoneCallId: id })).envs);
      }
      return { envs, cancelled: before || !!card?.cancelled, callId: hangUp ? phone.callId : null };
    });
    for (const env of done.envs) await publishEnvelope(redis, userId, env);
    if (done.cancelled) await changed(userId, id, 'cancelled');
    // 통화 중인 전화는 통화를 닫으며 끝난다(`cut`).
    if (done.callId) await closeCall({ db, redis, rooms }, done.callId, reason, now());
    return reply.status(204).send();
  });

  /** 같은 상대의 새 확인 카드를 올린다. 걸지 않는다. 열린 카드가 있으면 더 올리지 않는다. */
  route('POST', '/v1/phone-calls/:id/redial', async (_req, reply, userId, id) => {
    const from = await own(db, userId, id);
    const line = ctx.calls.phoneLine;
    if (from.practice ? !on() : line !== 'sip') throw notFound();
    if (!ENDED.has(from.status)) throw new ApiError(409, 'not_ended', '끝난 전화만 다시 걸 수 있어요.');
    const blocked = await redialRefusal(from);
    if (blocked) throw new ApiError(409, 'blocked_number', blocked);
    const at = new Date(now());
    const made = await db.transaction(async (tx) => {
      // 연달아 눌러도 카드는 하나다.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`pickle:phone:${userId}`}))`);
      const [open] = await tx
        .select({ id: phoneCalls.id })
        .from(phoneCalls)
        .innerJoin(pendingActions, sql`${pendingActions.payload}->>'phoneCallId' = ${phoneCalls.id}::text`)
        .where(
          and(
            eq(phoneCalls.userId, userId),
            eq(phoneCalls.status, 'awaiting_approval'),
            eq(phoneCalls.practice, from.practice),
            from.practice ? eq(phoneCalls.label, from.label) : eq(phoneCalls.number, from.number!),
            eq(phoneCalls.purpose, from.purpose),
            eq(pendingActions.state, 'open'),
          ),
        )
        .limit(1);
      if (open) return null;
      const [next] = await tx
        .insert(phoneCalls)
        .values({
          userId,
          contactId: from.contactId,
          practice: from.practice,
          label: from.label,
          purpose: from.purpose,
          terms: from.terms,
          disclose: from.disclose,
          secrets: from.secrets.map(({ id, label }) => ({ id, label })),
          leaveNumber: from.leaveNumber,
          shareNumber: from.shareNumber,
          kind: from.kind,
          existing: from.existing,
          number: from.number,
          numberSource: from.numberSource,
          sourceUrl: from.sourceUrl,
          sourceTitle: from.sourceTitle,
          numberHash: from.numberHash,
          status: 'awaiting_approval',
        })
        .returning({ id: phoneCalls.id });
      const card = { userId, phoneCallId: next!.id, now: at };
      return from.practice ? insertPhoneCallCard(tx, { ...card, values: from }) : insertRealPhoneCallCard(tx, { ...card, warning: await shortMinutesWarning(tx, ctx.calls.phonePlan, at) });
    });
    for (const env of made ?? []) await publishEnvelope(redis, userId, env);
    return reply.status(204).send();
  });

  route('POST', '/v1/phone-calls/:id/pick-up', async (req, _reply, userId, id): Promise<CallJoinResponse> => {
    if (!on()) throw notFound();
    await own(db, userId, id);
    const callId = await answerRing(ctx, userId, id, 'active');
    const held = await db.transaction(async (tx) => {
      if (!(await holdSession(tx, req.auth!.sessionId))) return false;
      await tx.update(calls).set({ sessionId: req.auth!.sessionId }).where(eq(calls.id, callId));
      return true;
    });
    if (!held) {
      await closeCall({ db, redis, rooms }, callId, 'user', now());
      throw signedOut();
    }
    return { callId, url: ctx.calls.livekit!.publicUrl, token: await rooms!.token(callId, userIdentity(userId)) };
  });

  route('POST', '/v1/phone-calls/:id/decline', async (_req, reply, userId, id) => {
    if (!on()) throw notFound();
    await own(db, userId, id);
    const callId = await answerRing(ctx, userId, id, 'declined');
    await closeCall({ db, redis, rooms }, callId, 'user', now());
    // 결과는 worker 가 낸다. 넣지 못해도 worker 의 정리가 낸다.
    await ctx.phoneQueue.add('call', { phoneCallId: id, userId }, { jobId: `phone-declined-${id}` }).catch((e) => _req.log.error({ error: (e as Error).name }, '거절한 전화의 결과를 줄 세우지 못함'));
    return reply.status(204).send();
  });
}
