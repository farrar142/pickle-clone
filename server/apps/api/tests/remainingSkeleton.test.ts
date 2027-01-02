// 명세 18 뼈대: 남의 말에 답장하지 못하고, 되돌린 줄은 어느 조회에도 없다.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { artifacts, messages, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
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

const say = async (s: Session, body: Record<string, unknown>, kind: 'text' | 'file' = 'text') =>
  (await postMessage(h.t.db, h.redis, { userId: s.user.id, role: 'user', kind, body })).message;
const get = async (s: Session, url: string) => (await h.app.inject({ method: 'GET', url, headers: bearer(s) })).json();

describe('답장', () => {
  it('남의 말과 되돌린 말은 거절하고, 내 말이면 적는다', async () => {
    const [me, other] = [await newSession(h), await newSession(h)];
    await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, me.user.id));
    const theirs = await say(other, { text: '남의 말' });
    const gone = await say(me, { text: '되돌린 말' });
    const mine = await say(me, { text: '내 말' });
    await h.t.db.update(messages).set({ rewoundAt: new Date() }).where(eq(messages.id, gone.id));

    const ws = await TestWs.connect(`${base}/v1/ws`, me.accessToken);
    const answered = (type: string, clientId: string) => ws.until(() => ws.frames.find((f) => f.type === type && f.payload.clientId === clientId));
    for (const replyTo of [theirs.id, gone.id, 'x']) {
      const clientId = randomUUID();
      ws.send('message.send', { clientId, text: '답', replyTo });
      expect((await answered('error', clientId)).payload.code).toBe('reply_missing');
    }
    const clientId = randomUUID();
    ws.send('message.send', { clientId, text: '답', replyTo: mine.id });
    const ack = await answered('message.ack', clientId);
    const [saved] = await h.t.db.select({ replyTo: messages.replyTo }).from(messages).where(eq(messages.id, ack.payload.messageId as string));
    expect(saved!.replyTo).toBe(mine.id);
    await ws.close();
  });
});

describe('되돌린 줄', () => {
  it('목록·앞뒤 읽기·검색·보관함의 채팅 자리에서 빠진다', async () => {
    const me = await newSession(h);
    const kept = await say(me, { text: '남는 바나나' });
    const [file] = (await h.t.db.insert(artifacts).values({ userId: me.user.id, name: 'a.md', mime: 'text/markdown', size: 1, objectKey: `k/${randomUUID()}` }).returning());
    const card = await say(me, { artifactId: file!.id, name: 'a.md' }, 'file');
    const gone = await say(me, { text: '되돌린 바나나' });
    for (const id of [card.id, gone.id]) await h.t.db.update(messages).set({ rewoundAt: new Date() }).where(eq(messages.id, id));

    const list = await get(me, '/v1/messages');
    expect(list.messages.map((m: { id: string }) => m.id)).toEqual([kept.id]);
    const around = await get(me, `/v1/messages?around=${kept.seq}`);
    expect(around.messages.map((m: { id: string }) => m.id)).toEqual([kept.id]);
    expect((await h.app.inject({ method: 'GET', url: `/v1/messages?around=${gone.seq}`, headers: bearer(me) })).statusCode).toBe(404);
    const found = (await h.app.inject({ method: 'POST', url: '/v1/search', headers: bearer(me), payload: { q: '바나나' } })).json();
    expect(found.results.map((x: { snippet: string }) => x.snippet)).toEqual(['남는 바나나']);
    const kept2 = await get(me, '/v1/artifacts');
    expect(kept2.items.find((a: { id: string }) => a.id === file!.id)?.messageSeq).toBeUndefined();
  });
});

describe('서버에 있는 것', () => {
  it('제공자를 켜지 않으면 모두 없다', async () => {
    const me = await newSession(h);
    expect(await get(me, '/v1/features')).toEqual({ documents: false, imageGeneration: false, mediaReading: false, pickleLook: true, mcpUserServers: false, mcpServerBrowser: false, taskProgress: true, vaultForgotId: true, connectRequests: true, connectCatalog: false });
  });
});
