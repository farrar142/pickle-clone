import { randomUUID } from 'node:crypto';
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { events, messages, sessions, users, notRewound } from '@pickle/db';
import { answerOffer, changeAutonomyTx, clearPending, currentStatus, isSuspended, markPending, postMessage, publishEnvelope, tellInviter, touchCalendarDevice, waitNonePending, wasDeleted, type Envelope, type OfferChoice } from '@pickle/events';
import { ACCOUNT_DELETED, AUTONOMY_OPTIONS, isValidWireMessage, type AutonomyLevel, type ChoiceBody, dictatedSpans, localeOf, localizeDeep } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { answerPermission } from '../permission.js';
import { MAX_TEXT, sendUserMessage } from '../userMessage.js';

/** `offer-card` 단추의 `optionId`. */
const OFFER_OPTIONS: Record<string, OfferChoice | undefined> = { daily: { kind: 'accept' }, time: { kind: 'later' }, decline: { kind: 'decline' } };

/** 액세스 토큰이 만료된 연결을 닫는 코드. 앱은 갱신한 뒤 마지막 이벤트 번호로 다시 붙는다. */
/** `message.send` 의 첨부 id 들. 없으면 빈 목록, 꼴이 틀리거나(겹침 포함) 너무 많으면 `null`. */
function attachmentIds(raw: unknown, max: number): string[] | null {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > max || !raw.every((id): id is string => typeof id === 'string' && UUID.test(id))) return null;
  return new Set(raw).size === raw.length ? raw : null;
}

export const CLOSE_TOKEN_EXPIRED = 4401;
/** 사용자가 정하는 clientId 는 UUID 만 받는다(서버가 만드는 `setup:`·`turn:`·`confirm:` 이름과 겹치지 않게). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** setTimeout 의 상한(약 24.8일). 넘기면 즉시 실행된다. */
const MAX_TIMER_MS = 2 ** 31 - 1;

export function registerWsRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, subscriber, now } = ctx;

  app.get('/v1/ws', { websocket: true, preHandler: requireAuth(ctx) }, (socket, req) => {
    const { userId, expiresAtMs } = req.auth!;
    const locale = localeOf(req.headers['accept-language']);
    const afterRaw = (req.query as { after?: string }).after;
    const after = afterRaw === undefined ? null : Number(afterRaw);
    const closeSocket = (code: number, reason: string) => {
      if (socket.readyState === socket.OPEN || socket.readyState === socket.CONNECTING) socket.close(code, reason);
    };
    if (after !== null && (!Number.isSafeInteger(after) || after < 0)) return closeSocket(1008, 'invalid after');

    const send = (env: Envelope) => {
      if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(env));
    };

    // 보낸 마지막 이벤트 번호. 재생·실시간이 이 번호로 서로 겹치지 않게 한다.
    let sent = after ?? 0;
    // 재생 중에 들어온 실시간 이벤트는 쌓아 뒀다가 재생이 끝난 뒤 처리한다.
    let live = false;
    const early: Envelope[] = [];
    // DB 읽기와 전송은 한 줄로 직렬화한다(번호 순서를 지키려고).
    let chain: Promise<void> = Promise.resolve();
    const enqueue = (fn: () => Promise<void>) => {
      chain = chain.then(fn).catch((e) => req.log.error({ err: e, userId }, 'ws 처리 실패'));
      return chain;
    };

    const catchUp = async (upTo?: number) => {
      const rows = await db
        .select()
        .from(events)
        .where(and(eq(events.userId, userId), gt(events.seq, sent), upTo === undefined ? undefined : sql`${events.seq} <= ${upTo}`))
        .orderBy(asc(events.seq));
      for (const r of rows) {
        send({ id: r.seq, type: r.type, ts: r.createdAt.toISOString(), payload: r.payload });
        sent = r.seq;
      }
    };

    const deliver = async (env: Envelope) => {
      // 일시적인 이벤트(status.changed)는 저장하지 않아 보낼 때 옮긴다.
      if (env.id === undefined) return send(env.type === 'status.changed' ? { ...env, payload: localizeDeep(locale, env.payload) } : env);
      if (env.id <= sent) return; // 이미 보낸 번호(재생과 구독이 겹침)
      if (env.id === sent + 1) {
        send(env);
        sent = env.id;
        return;
      }
      // 번호가 비었다: 앞 번호의 발행이 늦거나 구독이 끊긴 사이가 있다. DB 에서 순서대로 메운다.
      await catchUp(env.id);
    };

    let unsubscribe: (() => Promise<void>) | null = null;
    let closed = false;

    // 만료 시각에 4401 로 닫는다.
    const delay = Math.min(Math.max(expiresAtMs - now(), 0), MAX_TIMER_MS);
    const expiry = setTimeout(() => closeSocket(CLOSE_TOKEN_EXPIRED, 'token_expired'), delay);
    let uncut: (() => Promise<void>) | null = null;
    socket.on('close', () => {
      closed = true;
      clearTimeout(expiry);
      void unsubscribe?.();
      void uncut?.();
    });
    socket.on('error', () => socket.terminate());

    // 재접속 순서: 구독 먼저 → hello → DB 재생 → 쌓인 실시간 → 이후 실시간.
    void (async () => {
      // 세션이 폐기되면 만료를 기다리지 않고 닫는다. 앱은 갱신을 시도하고, 거절되면 로그아웃한다.
      const cut = () => void wasDeleted(db, userId).catch(() => false).then((deleted) => closeSocket(CLOSE_TOKEN_EXPIRED, deleted ? ACCOUNT_DELETED : 'session_revoked'));
      const offCut = await subscriber.subscribeSessionCut(req.auth!.sessionId, cut);
      if (closed) return void offCut();
      uncut = offCut;
      // 인증과 구독 사이에 폐기·정지됐으면 알림을 놓쳤다.
      const [alive] = await db.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.id, req.auth!.sessionId), isNull(sessions.revokedAt))).limit(1);
      if (!alive || (await isSuspended(db, userId))) return cut();
      const off = await subscriber.subscribe(userId, (env) => {
        if (!live) early.push(env);
        else void enqueue(() => deliver(env));
      });
      if (closed) return void off();
      unsubscribe = off;
      const [u] = await db.select({ last: users.lastEventSeq }).from(users).where(eq(users.id, userId)).limit(1);
      const lastEventId = u?.last ?? 0;
      if (after === null) sent = lastEventId; // after 가 없으면 지금부터
      send({ type: 'hello', ts: new Date(now()).toISOString(), payload: { lastEventId, serverTime: new Date(now()).toISOString(), status: localizeDeep(locale, await currentStatus(redis, userId)) } });
      await enqueue(async () => {
        await catchUp();
        live = true;
        for (const env of early.splice(0)) await deliver(env);
      });
    })().catch((e) => {
      req.log.error({ err: e, userId }, 'ws 시작 실패');
      closeSocket(1011, 'server error');
    });

    // 앱 → 서버. 한 연결의 메시지는 차례로 처리한다.
    let inbox: Promise<void> = Promise.resolve();
    socket.on('message', (data: Buffer) => {
      let msg: { type: string; payload: Record<string, string> };
      try {
        msg = JSON.parse(data.toString('utf8'));
      } catch {
        return closeSocket(1003, 'invalid json');
      }
      if (!isValidWireMessage(msg)) return closeSocket(1008, 'invalid message');
      inbox = inbox.then(() => handleClient(socket, msg)).catch((e) => req.log.error({ err: e, userId }, 'ws 입력 처리 실패'));
    });

    async function handleClient(s: WebSocket, msg: { type: string; payload: Record<string, string> }): Promise<void> {
      if (msg.type === 'message.send') {
        const attachments = attachmentIds((msg.payload as { attachments?: unknown }).attachments, ctx.config.attachments.maxPerMessage);
        if (!attachments) return closeSocket(1008, 'invalid attachments');
        const raw = String(msg.payload.text ?? '');
        const text = raw.trim();
        // 첨부가 있으면 글이 없어도 된다.
        if ((!text && attachments.length === 0) || text.length > MAX_TEXT) return closeSocket(1008, 'invalid text');
        const clientId = msg.payload.clientId!;
        if (!UUID.test(clientId)) return closeSocket(1008, 'invalid clientId');
        const reject = (code: string) => s.send(JSON.stringify({ type: 'error', ts: new Date(now()).toISOString(), payload: { code, clientId } }));
        const dictated = dictatedSpans(msg.payload.dictated, text, raw.length - raw.trimStart().length);
        const replyTo = (msg.payload as { replyTo?: unknown }).replyTo;
        if (replyTo !== undefined && (typeof replyTo !== 'string' || !UUID.test(replyTo))) return reject('reply_missing');
        const browser = (msg.payload as { browser?: unknown }).browser === 'server' ? { browser: 'server' as const } : {};
        const sent = await sendUserMessage(ctx, userId, { text, ...(dictated.length ? { dictated } : {}), ...browser }, clientId, attachments, replyTo);
        if (!sent.ok) return reject(sent.code);
        // 같은 clientId 의 재전송은 같은 ack.
        s.send(JSON.stringify({ type: 'message.ack', ts: new Date(now()).toISOString(), payload: { clientId, messageId: sent.messageId } }));
        // 기기 요청은 마지막으로 말을 보낸 휴대폰에 먼저 간다(명세 15 §7). 차례를 띄우기 전에 적는다.
        await touchCalendarDevice(db, req.auth!.sessionId, new Date(now()));
        await sent.enqueue();
      } else if (msg.type === 'permission.answer') {
        // 판정을 기다리는 동안 다음 말(다시 바꾸는 말)을 막지 않게 입력 줄 밖에서 돈다.
        void answer(s, msg.payload.requestId!, msg.payload.optionId!).catch((e) => req.log.error({ err: e, userId }, '허락 답 처리 실패'));
      } else if (msg.type === 'choice.select') {
        await selectChoice(msg.payload.messageId!, msg.payload.choiceId!);
      }
    }

    async function answer(s: WebSocket, requestId: string, optionId: string): Promise<void> {
      const reject = (code: string) => s.send(JSON.stringify({ type: 'error', ts: new Date(now()).toISOString(), payload: { code, requestId } }));
      const key = `pickle:rate:perm:${userId}:${Math.floor(now() / 60_000)}`;
      const count = await redis.incr(key);
      if (count === 1) await redis.expire(key, 120);
      if (count > ctx.config.permissionAnswerRatePerMinute) return reject('rate_limited');
      if (!UUID.test(requestId)) return reject('permission_not_found');
      // 판정을 기다리며 붙들기 전에 받았다고 알린다. 앱은 이 뒤로는 「보내지 못했어요」를 띄우지 않는다(둘째 조각 명세 §7).
      s.send(JSON.stringify({ type: 'permission.received', ts: new Date(now()).toISOString(), payload: { requestId } }));
      // 권하는 카드(`offer-card`)의 단추도 이 말로 온다. 옛 앱이 아는 유일한 단추 동작이다.
      const offered = OFFER_OPTIONS[optionId];
      if (offered) {
        const taken = await answerOffer(db, redis, { userId, actionId: requestId, choice: offered, now: new Date(now()) });
        // 이미 닫힌 카드는 그 갱신이 앱의 기다림을 거둔다.
        if (taken !== 'not_found') return;
      }
      const held = `${requestId}:${randomUUID()}`;
      await markPending(redis, 'held', userId, held, ctx.config.judgeHoldMs * 2);
      let result;
      try {
        await waitNonePending(redis, 'judging', userId, ctx.config.judgeHoldMs);
        result = await answerPermission({ db, redis, now, computerQueue: ctx.computerQueue, pcHub: ctx.pcHub }, { userId, requestId, optionId });
      } finally {
        await clearPending(redis, 'held', userId, held);
      }
      if (result === 'invalid_option') return closeSocket(1008, 'invalid option');
      if (result !== 'ok') reject(result);
    }

    async function selectChoice(messageId: string, choiceId: string): Promise<void> {
      const [m] = await db.select().from(messages).where(and(notRewound, eq(messages.id, messageId), eq(messages.userId, userId))).limit(1);
      const body = m?.kind === 'choice' && m.role === 'pickle' ? (m.body as unknown as ChoiceBody) : null;
      if (!body || body.purpose !== 'autonomy' || !AUTONOMY_OPTIONS.some((o) => o.id === choiceId) || !body.options.some((o) => o.id === choiceId)) {
        return closeSocket(1008, 'invalid choice');
      }
      // 처음 고르는 쪽만 이긴다(더블탭·두 기기). 졌으면 아무것도 하지 않는다.
      const won = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(messages)
          .set({ body: sql`${messages.body} || ${JSON.stringify({ selected: choiceId })}::jsonb` })
          .where(and(eq(messages.id, messageId), isNull(sql`${messages.body}->'selected'`)))
          .returning({ id: messages.id });
        if (!row) return null;
        // 화면·채팅에서 먼저 바꿨어도 나중에 누른 선택이 이긴다.
        let inviter: string | undefined;
        const changed = await changeAutonomyTx(tx, userId, choiceId as AutonomyLevel, (id) => (inviter = id));
        return { changed, inviter };
      });
      if (won) {
        if (won.changed) await publishEnvelope(redis, userId, won.changed);
        if (won.inviter) await tellInviter(db, redis, ctx.noticeQueue, won.inviter, userId);
        // 고른 것이 내 말풍선으로 남는다(관찰: 「제목: 설명」). 대화 차례는 만들지 않는다.
        const option = body.options.find((o) => o.id === choiceId)!;
        await postMessage(db, redis, { userId, role: 'user', kind: 'text', body: { text: `${option.title}: ${option.description}` }, clientId: `choice:${messageId}` });
        await ctx.chatQueue.enqueueChoiceConfirm(userId, messageId, choiceId);
      }
    }

  });
}
