import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { calls } from '@pickle/db';
import { callSayChannel } from '@pickle/events';
import { loadCallSettings } from '@pickle/protocol';
import { bearer, createHarness, newSession, type Harness } from '../helpers.js';

const ENV = { CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'ws://x', LIVEKIT_URL: 'ws://x', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's', VOICE_API_URL: 'http://x', VOICE_API_TOKEN: 't' };

let h: Harness;
let off: Harness;
beforeAll(async () => {
  h = await createHarness({}, { calls: loadCallSettings({ ...ENV, DEV_VOICE_ALLOW: '1' }) });
  off = await createHarness({}, { calls: loadCallSettings(ENV) });
});
afterAll(async () => {
  await h.close();
  await off.close();
});

const me = async (s: { accessToken: string }) => (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().user.id as string;
const say = (on: Harness, s: { accessToken: string }, id: string, text: string) => on.app.inject({ method: 'POST', url: `/__dev/calls/${id}/say`, headers: bearer(s), payload: { text } });

describe('POST /__dev/calls/{id}/say', () => {
  it('열린 내 통화에만 글을 넣는다', async () => {
    const mine = await newSession(h);
    const other = await newSession(h);
    const [call] = await h.t.db.insert(calls).values({ userId: await me(mine), kind: 'user' }).returning({ id: calls.id });
    const sub = new Redis(h.config.redisUrl);
    await sub.subscribe(callSayChannel(call!.id));
    const got = new Promise<string>((resolve) => sub.on('message', (_c, text: string) => resolve(text)));
    expect((await say(h, other, call!.id, '남의 말')).statusCode).toBe(404);
    expect((await say(h, mine, call!.id, ' 여보세요 ')).statusCode).toBe(202);
    await expect(got).resolves.toBe('여보세요');
    sub.disconnect();
  });

  it('DEV_VOICE_ALLOW 가 없으면 경로가 없다', async () => {
    const s = await newSession(off);
    expect((await say(off, s, '00000000-0000-0000-0000-000000000000', '안녕')).statusCode).toBe(404);
  });
});
