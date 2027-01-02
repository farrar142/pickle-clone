import { screenStyleOf } from '@pickle/agent';
import { LOGIN_CODE_MASK, maskNamedLoginCode, typedLoginCode, type DictatedSpan } from '@pickle/protocol';
import { and, eq, gt, inArray, or, sql } from 'drizzle-orm';
import { historyMarks, NO_MARKS } from '@pickle/core/base/marks.js';
import { appendEvent, artifacts, messages, notRewound, permissionRequests, pickles, users } from '@pickle/db';
import { keepSample, markPending, postMessage, postMessageTx, publishEnvelope, toWireArtifact, type Envelope } from '@pickle/events';
import type { AppContext } from './app.js';

/** 대화가 열리는 온보딩 단계(자율 수준 고르기부터). */
/** 말 하나의 최대 글자 수. */
export const MAX_TEXT = 4000;

/** 인증번호 카드가 열린 채 채팅에 번호를 적었을 때의 안내. */
export const LOGIN_CODE_IN_CHAT = '인증번호는 입력 카드에 넣어 주세요. 채팅에 적은 번호는 저장하지 않았어요.';

const CHAT_STEPS = new Set(['autonomy', 'done']);

export type SentMessage =
  | { ok: false; code: 'onboarding_required' | 'rate_limited' | 'attachment_missing' | 'reply_missing' }
  /** `enqueue` 는 받았다고 답한 뒤 부른다. 이미 있던 말이면 대화 차례를 다시 만들지 않는다. */
  | { ok: true; messageId: string; enqueue: () => Promise<void> };

/** 사용자의 말 하나를 저장한다: `message.send` 와 둘러보기 「시작하기」가 함께 쓴다. */
export async function sendUserMessage(ctx: AppContext, userId: string, body: { text: string; fromExplore?: true; dictated?: DictatedSpan[]; browser?: 'server' }, clientId: string, attachments: string[] = [], replyTo?: string, written = true): Promise<SentMessage> {
  const { db, redis, now } = ctx;
  const [u] = await db.select({ step: users.onboardingStep }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u || !CHAT_STEPS.has(u.step)) return { ok: false, code: 'onboarding_required' };
  // 사용자당 분당 한도(고정 창). 넘으면 저장도 모델 호출도 하지 않는다.
  const key = `pickle:rate:${userId}:${Math.floor(now() / 60_000)}`;
  const count = await redis.incr(key);
  if (count === 1) await redis.expire(key, 120);
  if (count > ctx.config.chatRatePerMinute) return { ok: false, code: 'rate_limited' };
  // 남의 말과 되돌린 말에는 답장하지 못한다. 이미 저장한 말의 재전송은 받는다.
  let marks = NO_MARKS;
  if (replyTo !== undefined) {
    const [quoted] = await db.select().from(messages).where(and(notRewound, eq(messages.id, replyTo), eq(messages.userId, userId))).limit(1);
    // rewound-ok: 멱등 키 찾기: 되돌린 말도 같은 말이다
    const [sent] = quoted ? [] : await db.select({ id: messages.id }).from(messages).where(and(eq(messages.userId, userId), eq(messages.clientId, clientId))).limit(1);
    if (!quoted && !sent) return { ok: false, code: 'reply_missing' };
    // 고른 말이 바깥 글이면 그 표시를 잇는다(명세 18 §5).
    if (quoted) marks = await historyMarks(db, [quoted]);
  }
  // 로그인 인증번호는 모델·대화 기록·표본에 가린 글만 남긴다(명세 21 §16.9). 저장하기 전에 가린다.
  const typed = typedLoginCode(body.text);
  // 앱이 맡기지 못하고 가린 글만 보낸 것도 열린 카드가 있으면 같은 안내를 한다.
  const card = typed !== null || body.text.includes(LOGIN_CODE_MASK) ? await codeCard(ctx, userId) : undefined;
  const forCard = card === 'open';
  // 방금 닫힌 카드에 적은 번호도 가려서 남긴다.
  const text = typed && card ? typed.masked : maskNamedLoginCode(body.text);
  if (text !== body.text) body = { text, ...(body.fromExplore ? { fromExplore: true as const } : {}), ...(body.browser ? { browser: body.browser } : {}) };
  const reply = { ...(replyTo === undefined ? {} : { replyTo }), ...(marks.tainted ? { tainted: true, outsideAt: marks.outsideAt } : {}) };
  // 말투 화면에서 고른 말은 모델에 기대지 않고 바로 저장한다. 말풍선이 앱에 돌아가기 전에 저장한다.
  const style = screenStyleOf(body.text);
  if (style) {
    // rewound-ok: 멱등 키 찾기: 다시 보낸 말이 그 뒤에 고친 말투를 덮지 않는다
    const [sent] = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.userId, userId), eq(messages.clientId, clientId))).limit(1);
    if (!sent) await db.update(pickles).set({ speechStyle: style }).where(eq(pickles.userId, userId));
  }
  const posted = attachments.length > 0 ? await postWithAttachments(ctx, userId, body.text, clientId, attachments, reply) : await postMessage(db, redis, { userId, role: 'user', kind: 'text', body, clientId, ...reply });
  if (!posted) return { ok: false, code: 'attachment_missing' };
  if (forCard) {
    // 값은 앱이 암호화해 맡겨야 한다. 서버는 받아 쓰지 않고 카드로 돌려보내며, 대화 차례를 만들지 않는다.
    if (posted.created) await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: LOGIN_CODE_IN_CHAT }, clientId: `login-code:${posted.message.id}` });
    return { ok: true, messageId: posted.message.id, enqueue: async () => {} };
  }
  // 개선용 표본은 사용자가 직접 친 글만: 첨부, 바깥 글에 답한 것, 서버가 지은 둘러보기 글은 넣지 않는다.
  if (posted.created && written && attachments.length === 0 && !marks.tainted) await keepSample(db, userId, posted.message.id, body.text, 'user');
  // 새 말의 판정이 끝날 때까지 버튼 답을 잡아 둔다(둘째 조각 명세 §6). 표시는 worker 가 치운다.
  if (posted.created) await markPending(redis, 'judging', userId, posted.message.id, ctx.config.judgeHoldMs);
  return { ok: true, messageId: posted.message.id, enqueue: async () => void (posted.created && (await ctx.chatQueue.enqueueTurn(userId, posted.message.id))) };
}

/** 카드가 뜨거나 닫힌 뒤 이만큼은 채팅에 적은 번호를 가린다. */
const LATE_CODE_MS = 15 * 60_000;

/** 답을 기다리는 인증번호 카드(`open`), 없으면 방금 떴던 것(`recent`). */
async function codeCard(ctx: AppContext, userId: string): Promise<'open' | 'recent' | undefined> {
  const since = new Date(Date.now() - LATE_CODE_MS);
  const cards = await ctx.db
    .select({ status: permissionRequests.status })
    .from(permissionRequests)
    .where(and(eq(permissionRequests.userId, userId), eq(permissionRequests.kind, 'vault'), sql`${permissionRequests.vault}->>'form' = 'code'`, or(eq(permissionRequests.status, 'open'), gt(permissionRequests.createdAt, since), gt(permissionRequests.answeredAt, since))));
  return cards.some((c) => c.status === 'open') ? 'open' : cards.length > 0 ? 'recent' : undefined;
}

class Missing extends Error {}

/**
 * 말 하나에 올린 첨부를 붙인다(명세 15 §3.3). 첨부는 한 번만 붙고, 남의 것·지운 것·다른 말에 붙은 것이 하나라도 있으면
 * 말을 남기지 않고 `null`. 같은 `clientId` 의 재전송은 앞의 말이다.
 */
async function postWithAttachments(ctx: AppContext, userId: string, text: string, clientId: string, ids: string[], reply: { replyTo?: string; tainted?: boolean; outsideAt?: number | null }) {
  const { db, redis } = ctx;
  try {
    const done = await db.transaction(async (tx) => {
      // 잠근 뒤 본다: 정리·지우기·같은 말의 재전송과 차례로 선다.
      const rows = await tx.select().from(artifacts).where(and(eq(artifacts.userId, userId), inArray(artifacts.id, ids))).orderBy(artifacts.id).for('update');
      const byId = new Map(rows.map((r) => [r.id, r]));
      const attached = ids.flatMap((id) => byId.get(id) ?? []);
      // 파일 이름은 바깥 글이다(명세 15 §4).
      const posted = await postMessageTx(tx, { userId, role: 'user', kind: 'text', clientId, tainted: true, ...reply, body: { text, attachments: attached.map((r) => ({ artifactId: r.id, name: r.name, mime: r.mime, size: r.size, ...(r.scan ? { scan: r.scan } : {}) })) } });
      if (!posted.created) return { posted, envs: [] as Envelope[] };
      if (attached.length !== ids.length || attached.some((r) => r.clientId === null || r.messageId !== null || r.deletedAt !== null)) throw new Missing();
      await tx.update(artifacts).set({ messageId: posted.message.id, tainted: true }).where(inArray(artifacts.id, ids));
      const envs = [posted.env!];
      // 보관함에는 보낸 때 나타난다.
      for (const r of attached) {
        const ev = await appendEvent(tx, userId, 'artifact.created', { artifact: toWireArtifact(r) });
        envs.push({ id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload } as Envelope);
      }
      return { posted, envs };
    });
    for (const env of done.envs) await publishEnvelope(redis, userId, env);
    return done.posted;
  } catch (e) {
    if (e instanceof Missing) return null;
    throw e;
  }
}
