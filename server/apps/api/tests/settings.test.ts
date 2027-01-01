import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { users } from '@pickle/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

describe('알림 설정', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  const put = (s: { accessToken: string }, payload: unknown) => h.app.inject({ method: 'PUT', url: '/v1/settings/notifications', headers: bearer(s), payload: payload as object });
  const settings = async (s: { accessToken: string }) => (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().settings;

  it('처음은 켜짐이고, 바꾼 값이 /v1/me 에 보이며 남의 설정은 그대로다', async () => {
    const s = await newSession(h);
    const other = await newSession(h);
    expect(await settings(s)).toEqual({ notifyAll: true, notifyTaskDone: true, notifyPeer: true, notifyProgress: true, notifyFriendRequest: true, notifyFriendAccept: true, notifyChat: true, marketing: false, notifyQuiet: true, quietFrom: 23, quietTo: 8 });
    const res = await put(s, { taskDone: false });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ all: true, taskDone: false, peer: true, progress: true, friendRequest: true, friendAccept: true, chat: true, marketing: false, quiet: true, quietFrom: 23, quietTo: 8 });
    expect(await settings(s)).toEqual({ notifyAll: true, notifyTaskDone: false, notifyPeer: true, notifyProgress: true, notifyFriendRequest: true, notifyFriendAccept: true, notifyChat: true, marketing: false, notifyQuiet: true, quietFrom: 23, quietTo: 8 });
    expect(await settings(other)).toEqual({ notifyAll: true, notifyTaskDone: true, notifyPeer: true, notifyProgress: true, notifyFriendRequest: true, notifyFriendAccept: true, notifyChat: true, marketing: false, notifyQuiet: true, quietFrom: 23, quietTo: 8 });
  });

  it('「피클 대화」 알림은 작업 끝과 따로 끈다', async () => {
    const s = await newSession(h);
    expect((await put(s, { friendAccept: false })).json()).toMatchObject({ friendRequest: true, friendAccept: false });
    await put(s, { friendAccept: true });
    expect((await put(s, { peer: false })).json()).toEqual({ all: true, taskDone: true, peer: false, progress: true, friendRequest: true, friendAccept: true, chat: true, marketing: false, quiet: true, quietFrom: 23, quietTo: 8 });
    expect(await settings(s)).toEqual({ notifyAll: true, notifyTaskDone: true, notifyPeer: false, notifyProgress: true, notifyFriendRequest: true, notifyFriendAccept: true, notifyChat: true, marketing: false, notifyQuiet: true, quietFrom: 23, quietTo: 8 });
  });

  it('로그인 안 했거나 값이 불리언이 아니면 거부', async () => {
    const s = await newSession(h);
    expect((await h.app.inject({ method: 'PUT', url: '/v1/settings/notifications', payload: { taskDone: false } })).statusCode).toBe(401);
    expect((await put(s, { taskDone: 'false' })).statusCode).toBe(400);
    expect((await put(s, {})).statusCode).toBe(400);
  });

  it('조용한 시간을 끄거나 바꾼다. 시작과 끝이 같거나 시가 아니면 받지 않는다', async () => {
    const s = await newSession(h);
    const put = (payload: object) => h.app.inject({ method: 'PUT', url: '/v1/settings/notifications', headers: bearer(s), payload });
    expect((await put({ quietFrom: 1, quietTo: 7 })).json()).toMatchObject({ quiet: true, quietFrom: 1, quietTo: 7 });
    expect((await put({ quiet: false })).json()).toMatchObject({ quiet: false, quietFrom: 1, quietTo: 7 });
    for (const bad of [{ quietFrom: 7 }, { quietTo: 24 }, { quietFrom: 1.5 }, { quietTo: '9' }]) expect((await put(bad)).statusCode).toBe(400);
  });

  it('알림에서 보낸 답장은 채팅의 말이 되고 한 번만 차례를 띄운다', async () => {
    const s = await newSession(h);
    const post = (payload: object) => h.app.inject({ method: 'POST', url: '/v1/messages', headers: bearer(s), payload });
    // 대화가 열리기 전에는 받지 않는다.
    const clientId = randomUUID();
    expect((await post({ text: '응', clientId })).statusCode).toBe(409);
    await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, s.user.id));
    const first = await post({ text: ' 응 ', clientId });
    expect(first.statusCode).toBe(200);
    expect((await post({ text: '응', clientId })).json()).toEqual(first.json());
    expect(h.chatJobs.filter((j) => j.userId === s.user.id)).toMatchObject([{ kind: 'turn', messageId: first.json().messageId }]);
    expect((await post({ text: '  ', clientId: randomUUID() })).statusCode).toBe(400);
  });
});
