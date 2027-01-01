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
    expect(await settings(s)).toEqual({ notifyAll: true, notifyTaskDone: true, notifyPeer: true, notifyProgress: true, notifyFriendRequest: true, notifyFriendAccept: true, notifyChat: true });
    const res = await put(s, { taskDone: false });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ all: true, taskDone: false, peer: true, progress: true, friendRequest: true, friendAccept: true, chat: true });
    expect(await settings(s)).toEqual({ notifyAll: true, notifyTaskDone: false, notifyPeer: true, notifyProgress: true, notifyFriendRequest: true, notifyFriendAccept: true, notifyChat: true });
    expect(await settings(other)).toEqual({ notifyAll: true, notifyTaskDone: true, notifyPeer: true, notifyProgress: true, notifyFriendRequest: true, notifyFriendAccept: true, notifyChat: true });
  });

  it('「피클 대화」 알림은 작업 끝과 따로 끈다', async () => {
    const s = await newSession(h);
    expect((await put(s, { friendAccept: false })).json()).toMatchObject({ friendRequest: true, friendAccept: false });
    await put(s, { friendAccept: true });
    expect((await put(s, { peer: false })).json()).toEqual({ all: true, taskDone: true, peer: false, progress: true, friendRequest: true, friendAccept: true, chat: true });
    expect(await settings(s)).toEqual({ notifyAll: true, notifyTaskDone: true, notifyPeer: false, notifyProgress: true, notifyFriendRequest: true, notifyFriendAccept: true, notifyChat: true });
  });

  it('로그인 안 했거나 값이 불리언이 아니면 거부', async () => {
    const s = await newSession(h);
    expect((await h.app.inject({ method: 'PUT', url: '/v1/settings/notifications', payload: { taskDone: false } })).statusCode).toBe(401);
    expect((await put(s, { taskDone: 'false' })).statusCode).toBe(400);
    expect((await put(s, {})).statusCode).toBe(400);
  });
});
