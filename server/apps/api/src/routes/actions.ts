// 확인 카드의 승인·닫기 `/v1/actions/{id}/approve|dismiss`(명세 06 §11, #474).
// 일정 넣기는 worker 의 `connect` 작업이 한다(api 는 비밀 보관에서 값을 열 수 없다).
// 전화 카드의 승인은 전화를 줄 세우거나 아침으로 예약한다(명세 07 §8, 명세 14 §6.4).
import { isPhoneNight, isPracticePhone, WAKE_CALL_TITLE, type ScheduleRule, nextPhoneMorning, normalizePhoneNumber, PHONE_APPROVE_LABELS, realPhoneRefusalText, type PhoneApproveRequest } from '@pickle/protocol';
import { and, eq, ne } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { calls, cards, pendingActions, phoneCalls, sessions, type DbExecutor, mcpDeviceFlows, mcpFlows } from '@pickle/db';
import type { McpAddPayload } from '@pickle/core/mcp/addCard.js';
import { dropUnconnected } from '@pickle/core/mcp/userServers.js';
import { answerOffer, checkRealPhone, closePhoneAction, createSchedule, ScheduleError, expireEarlierPhoneQuestions, patchCardTx, phoneLimitReached, phoneNumberHash, PHONE_LIMIT_TEXT, publishEnvelope, publishEvent, readMyPhoneNumber, type PhoneCallPayload } from '@pickle/events';
import type { PatchOp, PendingActionState } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATUS_TEXT = { approved: '넣는 중이에요', dismissed: '닫았어요', expired: '시간이 지나 닫았어요' } as const;
const PHONE_NOT_CALLED_TEXT = '걸지 않았어요';

/** 일정 카드를 닫은 것은 넣지 않기를 고른 것이다. */
const NOT_DONE_TEXT = { calendar_add: '일정에 넣지 않았어요', calendar_change: '바꾸지 않았어요', calendar_delete: '지우지 않았어요', mail_change: '메일은 그대로 두었어요', mail_send: '보내지 않았어요' };

/** 실제 전화 카드의 승인 본문. 빠지거나 틀리면 걸지 않는다 — 카드를 모르는 지난 앱이 누른 것일 수 있다. */
function realApproval(body: unknown): Omit<PhoneApproveRequest, 'version'> {
  const b = (body ?? {}) as Partial<Record<keyof PhoneApproveRequest, unknown>>;
  if (b.cardVersion !== 3 || typeof b.shareNumber !== 'boolean' || (b.when !== 'now' && b.when !== 'morning' && b.when !== 'nightNow') || (b.myNumber !== undefined && typeof b.myNumber !== 'string')) throw new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
  return { cardVersion: 3, shareNumber: b.shareNumber, when: b.when, myNumber: b.myNumber };
}

/** 메일 목록 카드에서 뺀 줄. 카드에 없는 값이거나 모두 빼면 받지 않는다. */
function excluded(body: unknown, payload: unknown): string[] | undefined {
  const got = (body as { exclude?: unknown } | null)?.exclude;
  if (got === undefined) return undefined;
  const keys = new Set(((payload as { items?: Array<{ key: string }> }).items ?? []).map((i) => i.key));
  if (!Array.isArray(got) || !got.every((k) => typeof k === 'string' && keys.has(k)) || (got.length > 0 && new Set(got).size >= keys.size)) throw new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
  return [...new Set(got as string[])];
}

/** 메일 보내기 카드에서 고른 주소. 고를 것이 있으면 카드에 있는 것 하나여야 한다. */
function picked(body: unknown, payload: unknown): string | undefined {
  const options = (payload as { choice?: { options: string[] } | null }).choice?.options;
  if (!options) return undefined;
  const got = (body as { pick?: unknown } | null)?.pick;
  if (typeof got !== 'string' || !options.includes(got)) throw new ApiError(400, 'invalid_request', '받는 사람을 골라 주세요.');
  return got;
}

const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const closed = () => new ApiError(409, 'version', '카드가 바뀌었어요. 다시 확인해 주세요.');

export function registerActionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis } = ctx;
  const auth = requireAuth(ctx);

  /** 카드를 그린 뒤 밤낮이 바뀌었다. 버튼과 version 을 고쳐 다시 누르게 한다. */
  async function redraw(tx: DbExecutor, userId: string, a: { id: string; version: number }, when: 'now' | 'morning') {
    const version = a.version + 1;
    await tx.update(pendingActions).set({ version }).where(eq(pendingActions.id, a.id));
    const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, a.id)).limit(1);
    const ops: PatchOp[] = [
      { op: 'replace', path: '/when', value: when },
      { op: 'replace', path: '/approveLabel', value: PHONE_APPROVE_LABELS[when] },
      { op: 'replace', path: '/version', value: version },
    ];
    const envs = card ? [(await patchCardTx(tx, { userId, cardId: card.id, ops })).env] : [];
    return { envs, version, cancelled: null, state: 'open' as const, set: null, stale: true, refused: null };
  }

  /** 걸 수 없는 까닭을 카드의 경고 줄에 보인다. 카드는 열린 채 둔다(명세 14 §10.1). */
  async function warn(tx: DbExecutor, userId: string, actionId: string, text: string) {
    const [card] = await tx.select({ id: cards.id, state: cards.state }).from(cards).where(eq(cards.actionId, actionId)).limit(1);
    if (!card || (card.state as { warning?: string | null }).warning === text) return [];
    return [(await patchCardTx(tx, { userId, cardId: card.id, ops: [{ op: 'replace', path: '/warning', value: text }] })).env];
  }

  /** 본인에게 거는 정해 둔 전화의 예약. 때가 되면 worker 가 카드 없이 건다. */
  async function reserveWake(userId: string, phone: { label: string; purpose: string; practice: boolean }, rule: ScheduleRule, now: Date) {
    const said = `${WAKE_CALL_TITLE} — ${phone.purpose}`;
    const call = { said, practice: phone.practice, values: { label: phone.label, purpose: phone.purpose, terms: { wake: true }, disclose: [] } };
    try {
      await createSchedule(db, redis, { userId, kind: 'task', madeBy: 'user', title: WAKE_CALL_TITLE, instruction: said, rule, target: { call } }, now);
    } catch (e) {
      if (!(e instanceof ScheduleError)) throw e;
      throw new ApiError(409, 'phone_refused', e.code === 'past' ? '지난 시각이라 예약하지 않았어요. 언제 걸지 다시 말해 주세요.' : '예약이 가득 차서 걸 때를 잡지 못했어요. 필요 없는 예약을 지우고 다시 부탁해 주세요.');
    }
  }

  /** `phone_call` 카드. 승인하면 줄 서거나(밤의 실제 전화는 아침 예약) 언제 거는지는 worker 가 정한다. */
  async function answerPhone(req: FastifyRequest, reply: FastifyReply, approve: boolean, id: string, version: number) {
    const userId = req.auth!.userId;
    const done = await db.transaction(async (tx) => {
      const [a] = await tx.select().from(pendingActions).where(and(eq(pendingActions.id, id), eq(pendingActions.userId, userId))).for('update');
      if (!a) throw notFound();
      if (a.version !== version || a.state !== 'open') throw closed();
      const now = new Date(ctx.now());
      const { phoneCallId, repeat } = a.payload as PhoneCallPayload;
      const close = async (state: 'done' | 'failed' | 'dismissed' | 'expired', statusText: string) => ({ ...(await closePhoneAction(tx, { userId, action: a, state, statusText, now })), phoneCallId, state, set: null as 'queued' | 'scheduled' | null, stale: false, refused: null as string | null });
      if (a.expiresAt && a.expiresAt <= now) return close('expired', STATUS_TEXT.expired);
      if (!approve) return close('dismissed', PHONE_NOT_CALLED_TEXT);
      const [phone] = await tx
        .select({ status: phoneCalls.status, label: phoneCalls.label, purpose: phoneCalls.purpose, practice: phoneCalls.practice, number: phoneCalls.number, numberSource: phoneCalls.numberSource, terms: phoneCalls.terms, existing: phoneCalls.existing })
        .from(phoneCalls)
        .where(and(eq(phoneCalls.id, phoneCallId), eq(phoneCalls.userId, userId)))
        .for('update');
      // 통화를 끝내며 취소한 전화의 카드가 아직 열려 있을 수 있다.
      if (phone?.status !== 'awaiting_approval') return close('dismissed', STATUS_TEXT.dismissed);
      if (repeat) {
        if (phone.practice ? !isPracticePhone(ctx.calls.phoneLine) : ctx.calls.phoneLine !== 'sip') throw notFound();
        // 예약이 안 만들어지면 카드는 열린 채다.
        await reserveWake(userId, phone, repeat, now);
        const done = await close('done', '예약했어요');
        // 걸린 전화가 아니니 기록에 남기지 않는다.
        await tx.delete(phoneCalls).where(eq(phoneCalls.id, phoneCallId));
        return { ...done, cancelled: phoneCallId };
      }
      let real: Omit<PhoneApproveRequest, 'version'> | null = null;
      let sharedNumberHash: string | null = null;
      if (phone.practice) {
        if (!isPracticePhone(ctx.calls.phoneLine)) throw notFound();
        if (await phoneLimitReached(tx, userId, now)) return close('failed', PHONE_LIMIT_TEXT);
      } else {
        const { phoneLine, phoneSip: sip, phonePlan: plan } = ctx.calls;
        if (phoneLine !== 'sip' || !sip) throw notFound();
        real = realApproval(req.body);
        const night = isPhoneNight(now);
        // 낮 카드의 「걸기」는 밤에, 「아침 8시에 걸기」는 낮에 뜻이 달라진다. 「지금 걸기」는 언제 눌러도 지금이다.
        if (real.when === (night ? 'now' : 'morning')) return { ...(await redraw(tx, userId, a, night ? 'morning' : 'now')), phoneCallId };
        // 아침 예약은 거는 시각의 하루 통수·과금 기간으로 본다. `busy` 는 줄에서 기다리면 풀린다.
        const at = real.when === 'morning' ? nextPhoneMorning(now) : now;
        const check = await checkRealPhone(tx, { userId, number: phone.number ?? '', source: phone.numberSource ?? 'web', now: at, terms: phone.terms, existing: phone.existing }, { sip, plan });
        if (!check.ok && check.reason !== 'busy' && check.reason !== 'night') {
          const refused = realPhoneRefusalText(check, plan.perDay);
          return { envs: await warn(tx, userId, a.id, refused), phoneCallId, version, cancelled: null, state: 'open' as const, set: null, stale: false, refused };
        }
        if (real.shareNumber) {
          const mine = await readMyPhoneNumber(tx, { userId, secret: sip.numberHashKey });
          if (!mine) throw new ApiError(409, 'no_phone_number', '내 전화번호를 먼저 저장해 주세요.');
          // 다른 기기에서 바꿨으면 카드에 보인 번호가 아니다.
          if (real.myNumber !== undefined && normalizePhoneNumber(real.myNumber) !== mine) throw new ApiError(409, 'phone_number_changed', '내 전화번호가 바뀌었어요. 다시 확인해 주세요.');
          sharedNumberHash = phoneNumberHash(mine, sip.numberHashKey);
        }
      }
      const shared = real ? { shareNumber: real.shareNumber, sharedNumberHash } : {};
      // 새로 거는 전화가 앞 전화의 남은 물음을 대신한다.
      const earlier = real && phone.number ? await expireEarlierPhoneQuestions(tx, { userId, number: phone.number }) : [];
      const approved = async (statusText: string, set: 'queued' | 'scheduled') => {
        const done = await close('done', statusText);
        return { ...done, envs: [...done.envs, ...earlier], set };
      };
      if (real?.when === 'morning') {
        await tx.update(phoneCalls).set({ ...shared, status: 'scheduled', scheduledAt: nextPhoneMorning(now), queuedAt: now }).where(eq(phoneCalls.id, phoneCallId));
        return approved('아침 8시에 걸게요', 'scheduled');
      }
      const nightOk = real?.when === 'nightNow' && isPhoneNight(now);
      await tx.update(phoneCalls).set({ ...shared, nightOk, status: 'queued', queuedAt: now }).where(eq(phoneCalls.id, phoneCallId));
      const [talking] = await tx.select({ id: calls.id }).from(calls).where(and(eq(calls.userId, userId), eq(calls.kind, 'user'), ne(calls.status, 'ended'))).limit(1);
      return approved(talking ? '통화를 마친 뒤에 걸게요' : '걸게요', 'queued');
    });
    for (const env of done.envs) await publishEnvelope(redis, userId, env);
    const status = done.set ?? (done.cancelled ? 'cancelled' : null);
    if (status) await publishEvent(db, redis, userId, 'phone.changed', { phoneCallId: done.phoneCallId, status });
    if (done.state === 'expired' || done.stale) throw closed();
    if (done.refused) throw new ApiError(409, 'phone_refused', done.refused);
    // 넣지 못해도 통화 청소 일이 줄 선 전화를 다시 넣는다.
    if (done.set === 'queued') await ctx.phoneQueue.add('call', { phoneCallId: done.phoneCallId, userId }, { jobId: `phone-${done.phoneCallId}` }).catch((e) => req.log.error({ error: (e as Error).name }, '전화를 줄 세우지 못함'));
    return reply.status(204).send();
  }

  async function answer(req: FastifyRequest, reply: FastifyReply, approve: boolean) {
    const userId = req.auth!.userId;
    const { id } = req.params as { id: string };
    const version = (req.body as { version?: unknown } | null)?.version;
    const phoneOn = isPracticePhone(ctx.calls.phoneLine) || ctx.calls.phoneLine === 'sip';
    if ((!ctx.connect.enabled && !phoneOn) || !UUID.test(id)) throw notFound();
    if (!Number.isInteger(version)) throw new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
    const [kind] = await db.select({ kind: pendingActions.kind }).from(pendingActions).where(and(eq(pendingActions.id, id), eq(pendingActions.userId, userId)));
    if (kind?.kind === 'phone_call') {
      if (!phoneOn) throw notFound();
      return answerPhone(req, reply, approve, id, version as number);
    }
    if (!ctx.connect.enabled) throw notFound();
    if (kind?.kind === 'automation_offer') {
      const time = (req.body as { time?: unknown }).time;
      if (time !== undefined && typeof time !== 'string') throw new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
      const choice = approve ? ({ kind: 'accept', time } as const) : ({ kind: 'decline' } as const);
      const result = await answerOffer(db, redis, { userId, actionId: id, choice, version: version as number, now: new Date(ctx.now()) });
      if (result === 'not_found') throw notFound();
      if (result === 'closed') throw closed();
      if (result === 'invalid') throw new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
      return reply.status(204).send();
    }

    const done = await db.transaction(async (tx) => {
      const [a] = await tx.select().from(pendingActions).where(and(eq(pendingActions.id, id), eq(pendingActions.userId, userId))).for('update');
      if (!a) throw notFound();
      // 연결 카드는 승인이 없다(단추가 연결 흐름을 연다). 「나중에」만 받는다.
      const mail = a.kind === 'mail_change';
      const send = a.kind === 'mail_send';
      /** 먼저 말하기의 제안 단추: 누른 것은 worker 가 한다. */
      const suggestion = a.kind === 'suggestion';
      /** 단추로 실행하는 일정·메일 카드. */
      const runs = mail || send || a.kind === 'calendar_add' || a.kind === 'calendar_change' || a.kind === 'calendar_delete';
      if (approve && !runs && !suggestion) throw notFound();
      // 보내지 않으면 뺀 줄이 없는 것이다. 실패한 카드를 다시 누를 때 앞의 뺀 줄이 남지 않는다.
      const exclude = mail && approve ? (excluded(req.body, a.payload) ?? []) : undefined;
      const pick = send && approve ? picked(req.body, a.payload) : undefined;
      // 휴대폰 캘린더에 쓰는 카드는 그 휴대폰에서만 누른다. 거두는 것은 어디서나 한다.
      const target = (a.payload as { device?: { deviceId?: string } }).device?.deviceId;
      if (approve && target) {
        const [session] = await tx.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, req.auth!.sessionId)).limit(1);
        if (session?.deviceId !== target) throw new ApiError(409, 'other_device', '이 일정이 있는 휴대폰에서 눌러 주세요.');
      }
      // 넣지 못한 일정은 다시 넣거나 넣지 않기를 고른다.
      const from: PendingActionState[] = approve || runs ? ['open', 'failed'] : ['open'];
      if (a.version !== version || !from.includes(a.state)) throw closed();
      const now = ctx.now();
      // 정리가 아직 닫지 않은 만료 카드는 여기서 닫는다.
      const state = a.expiresAt && a.expiresAt.getTime() <= now ? 'expired' : approve ? 'approved' : 'dismissed';
      const next = a.version + 1;
      await tx
        .update(pendingActions)
        .set({ state, version: next, ...(state === 'approved' ? { payload: { ...(a.payload as object), ...(exclude ? { exclude } : {}), ...(pick ? { pick } : {}), approvedAt: new Date(now).toISOString() } } : {}) })
        .where(eq(pendingActions.id, a.id));
      const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, a.id)).limit(1);
      const ops: PatchOp[] = [
        { op: 'replace', path: '/status', value: state },
        { op: 'replace', path: '/statusText', value: state === 'dismissed' && runs ? NOT_DONE_TEXT[a.kind as keyof typeof NOT_DONE_TEXT] : state === 'approved' && (a.payload as { undo?: boolean }).undo ? '되돌리는 중이에요' : state === 'approved' && (mail || suggestion) ? '하는 중이에요' : state === 'approved' && send ? '보내는 중이에요' : STATUS_TEXT[state] },
        { op: 'replace', path: '/version', value: next },
      ];
      // 고른 주소는 닫힌 카드의 받는 사람 칸에 남긴다.
      if (pick) {
        const p = a.payload as { choice: { field: 'to' | 'cc' | 'bcc' } } & Record<'to' | 'cc' | 'bcc', string[]>;
        ops.push({ op: 'replace', path: `/${p.choice.field}`, value: [...p[p.choice.field], pick] }, { op: 'replace', path: '/choice', value: null });
      }
      const env = card ? (await patchCardTx(tx, { userId, cardId: card.id, ops })).env : null;
      // 취소한 MCP 추가는 승인을 기다리던 흐름과 연결하지 못한 서버 행을 함께 지운다.
      const added = a.kind === 'mcp_add' ? (a.payload as McpAddPayload).serverId : undefined;
      if (added) {
        await tx.delete(mcpDeviceFlows).where(and(eq(mcpDeviceFlows.userId, userId), eq(mcpDeviceFlows.serverId, added)));
        await tx.delete(mcpFlows).where(and(eq(mcpFlows.userId, userId), eq(mcpFlows.serverId, added)));
        await dropUnconnected(tx, userId, added);
      }
      return { state, version: next, env, mail, send, suggestion };
    });
    if (done.env) await publishEnvelope(redis, userId, done.env);
    if (done.state === 'expired') throw closed();
    // 넣지 못해도 카드는 「승인」으로 남고 worker 의 정리가 다시 넣는다.
    if (done.state === 'approved') {
      const [kind, name] = done.suggestion ? (['suggestion', 'suggestion'] as const) : done.send ? (['mail_send', 'mail-send'] as const) : done.mail ? (['mail_change', 'mail-change'] as const) : (['calendar_add', 'calendar-add'] as const);
      await ctx.connectQueue.add(kind, { kind, userId, actionId: id }, { jobId: `${name}-${id}-${done.version}` }).catch((e) => req.log.error({ error: (e as Error).name, kind }, '승인한 일을 줄 세우지 못함'));
    }
    return reply.status(204).send();
  }

  for (const verb of ['approve', 'dismiss'] as const) {
    app.route({
      method: 'POST',
      url: `/v1/actions/:id/${verb}`,
      preHandler: auth,
      handler: async (req, reply) => {
        try {
          return await answer(req, reply, verb === 'approve');
        } catch (e) {
          if (e instanceof ApiError) return sendError(reply, e);
          throw e;
        }
      },
    });
  }
}
