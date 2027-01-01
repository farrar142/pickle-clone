// 명세 18 §5: 「이 말부터 지우기」의 라우트와 답장 인용.
import { randomUUID } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { calls, diaries, events, improvementSamples, messages, tasks, users } from '@pickle/db';
import { insertCard, postMessage } from '@pickle/events';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';
import { TestWs } from './wsClient.js';

let h: Harness;
let base: string;
beforeAll(async () => {
  h = await createHarness();
  await h.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = h.app.server.address();
  base = `ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterAll(() => h.close());

async function newUser(): Promise<Session> {
  const s = await newSession(h);
  await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, s.user.id));
  return s;
}
const post = async (s: Session, role: 'user' | 'pickle', text: string, more: { clientId?: string; tainted?: boolean; body?: Record<string, unknown> } = {}) =>
  (await postMessage(h.t.db, h.redis, { userId: s.user.id, role, kind: 'text', body: { text, ...more.body }, ...(more.clientId ? { clientId: more.clientId } : {}), ...(more.tainted ? { tainted: true } : {}) })).message;
const rewind = (s: Session, id: string) => h.app.inject({ method: 'POST', url: `/v1/messages/${id}/rewind`, headers: bearer(s) });
const texts = async (s: Session) => (await h.app.inject({ method: 'GET', url: '/v1/messages', headers: bearer(s) })).json().messages.map((m: { body: { text?: string } }) => m.body.text ?? '(카드)');

describe('되돌리기', () => {
  it('고른 말부터 뒤를 감추고 모든 기기에 알린다. 앞의 말은 다시 답하지 않는다', async () => {
    const me = await newUser();
    const first = await post(me, 'user', '앞의 말');
    const from = await post(me, 'user', '점심 얘기');
    await post(me, 'pickle', '점심 답', { clientId: `turn:${from.id}` });
    await post(me, 'user', '뒤의 말');

    expect((await rewind(me, from.id)).statusCode).toBe(204);
    expect(await texts(me)).toEqual(['앞의 말']);
    const found = (await h.app.inject({ method: 'POST', url: '/v1/search', headers: bearer(me), payload: { q: '점심' } })).json();
    expect(found.results).toEqual([]);
    const all = await h.t.db.select().from(events).where(eq(events.userId, me.user.id)).orderBy(asc(events.seq));
    expect(all.at(-1)).toMatchObject({ type: 'messages.rewound', payload: { fromSeq: from.seq } });
    const [kept] = await h.t.db.select({ body: messages.body }).from(messages).where(eq(messages.id, first.id));
    expect((kept!.body as { answered?: unknown }).answered).toBeDefined();
    // 다른 기기에서 먼저 되돌렸다.
    expect((await rewind(me, from.id)).statusCode).toBe(404);
  });

  it('지운 말의 일기와 개선용 표본도 지운다. 직접 고친 일기와 지운 자리는 남긴다', async () => {
    const me = await newUser();
    const userId = me.user.id;
    const old = await post(me, 'user', '앞의 말');
    const from = await post(me, 'user', '지울 말');
    const used = await post(me, 'user', '이미 쓴 표본');
    await h.t.db.insert(improvementSamples).values([{ messageId: old.id, userId, text: 'a' }, { messageId: from.id, userId, text: 'b' }, { messageId: used.id, userId, text: 'c', usedAt: new Date() }]);
    const add = (title: string, endSeq: number, more: { editedAt?: Date; deletedAt?: Date } = {}) => h.t.db.insert(diaries).values({ userId, title, body: 'b', fromDate: '2026-12-20', toDate: '2026-12-20', endSeq, ...more });
    await add('앞', old.seq!);
    await add('걸친', from.seq!);
    await add('고친', used.seq!, { editedAt: new Date() });
    await add('지운', used.seq! + 1, { deletedAt: new Date() });

    expect((await rewind(me, from.id)).statusCode).toBe(204);
    const left = await h.t.db.select({ title: diaries.title, endSeq: diaries.endSeq }).from(diaries).where(eq(diaries.userId, userId));
    // 남긴 것의 쓴 자리는 앞으로 당겨, 걸친 일기의 남은 말이 다시 일기가 된다.
    expect(left.sort((a, b) => a.title.localeCompare(b.title))).toEqual([{ title: '고친', endSeq: old.seq }, { title: '앞', endSeq: old.seq }, { title: '지운', endSeq: old.seq }]);
    const samples = await h.t.db.select({ text: improvementSamples.text }).from(improvementSamples).where(eq(improvementSamples.userId, userId));
    expect(samples.map((s) => s.text).sort()).toEqual(['a', 'c']);
  });

  it('남의 말과 피클의 말은 되돌리지 않는다', async () => {
    const [me, other] = [await newUser(), await newUser()];
    const theirs = await post(other, 'user', '남의 말');
    const bot = await post(me, 'pickle', '피클의 말');
    for (const id of [theirs.id, bot.id, 'x']) expect((await rewind(me, id)).statusCode).toBe(404);
  });

  it('뒤에 답할 카드나 진행 중인 작업·통화가 있으면 거절하고 아무것도 감추지 않는다', async () => {
    const card = async (s: Session) => void (await insertCard(h.t.db, { userId: s.user.id, bundleRef: 'screen-card@1', state: { status: 'open' } }));
    const task = async (s: Session, from: string) => void (await h.t.db.insert(tasks).values({ userId: s.user.id, status: 'running', messageId: from }));
    const call = async (s: Session) => void (await h.t.db.insert(calls).values({ userId: s.user.id, kind: 'user', status: 'active' }));
    for (const block of [card, task, call]) {
      const me = await newUser();
      const from = await post(me, 'user', '부탁');
      await block(me, from.id);
      const res = await rewind(me, from.id);
      expect(res.statusCode).toBe(409);
      expect(res.json().error.message).toBe('끝나지 않은 일이 있어요');
      expect((await texts(me))[0]).toBe('부탁');
    }
  });

  it('도는 채팅 차례가 끝난 뒤에 처리해 그 답까지 감춘다', async () => {
    const me = await newUser();
    const from = await post(me, 'user', '지울 말');
    const key = `pickle:chat-lock:${me.user.id}`;
    await h.redis.set(key, 'turn', 'PX', 10_000);
    const res = rewind(me, from.id);
    await post(me, 'pickle', '도는 차례의 답', { clientId: `turn:${from.id}` });
    await h.redis.del(key);
    expect((await res).statusCode).toBe(204);
    expect(await texts(me)).toEqual([]);
  });
});

describe('답장 인용', () => {
  it('이벤트와 목록에 고른 말 한 줄을 싣고, 바깥 글의 표시를 잇고, 감춘 말은 지운 것으로 낸다', async () => {
    const me = await newUser();
    const quoted = await post(me, 'pickle', '메일에서 옮긴 말', { tainted: true, body: { external: true } });
    const ws = await TestWs.connect(`${base}/v1/ws`, me.accessToken);
    const clientId = randomUUID();
    ws.send('message.send', { clientId, text: '이거 다시 설명해', replyTo: quoted.id });
    const created = await ws.until(() => ws.frames.find((f) => f.type === 'message.created' && (f.payload.message as { body: { text?: string } }).body.text === '이거 다시 설명해'));
    const sent = created.payload.message as { id: string; replyTo?: unknown };
    const quote = { messageId: quoted.id, seq: quoted.seq, role: 'pickle', text: '메일에서 옮긴 말' };
    expect(sent.replyTo).toEqual(quote);
    const [row] = await h.t.db.select({ tainted: messages.tainted, outsideAt: messages.outsideAt }).from(messages).where(eq(messages.id, sent.id));
    expect(row!.tainted).toBe(true);
    expect(row!.outsideAt).not.toBeNull();
    const listed = async () => (await h.app.inject({ method: 'GET', url: '/v1/messages', headers: bearer(me) })).json().messages.at(-1).replyTo;
    expect(await listed()).toEqual(quote);
    await h.t.db.update(messages).set({ rewoundAt: new Date() }).where(eq(messages.id, quoted.id));
    expect(await listed()).toEqual({ messageId: quoted.id, text: '', deleted: true });
    await ws.close();
  });
});
