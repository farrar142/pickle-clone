import { openStagingModels, type StagingModels } from '@pickle/events';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, newSession, testConfig, type Harness } from '../helpers.js';

const STAGING = { DEV_CLOCK_ALLOW: '1', DEV_LLM_ALLOW: '1', MODEL_BRIDGE_URL: 'http://claude-bridge:8093', MODEL_BRIDGE_TOKEN: 'fake-bridge-token' };

describe('/__dev/real-model', () => {
  const redis = new Redis(testConfig().redisUrl, { maxRetriesPerRequest: null });
  let staging: StagingModels;
  let h: Harness;
  let off: Harness;
  let prod: Harness;

  beforeAll(async () => {
    staging = (await openStagingModels(STAGING, redis))!;
    const bridgeOff = (await openStagingModels({ ...STAGING, MODEL_BRIDGE_TOKEN: '' }, redis))!;
    h = await createHarness({}, { stagingModels: staging });
    off = await createHarness({}, { stagingModels: bridgeOff });
    // 운영의 env: 시험용 값이 없다.
    prod = await createHarness({}, { stagingModels: await openStagingModels({ MODEL_BRIDGE_URL: STAGING.MODEL_BRIDGE_URL, MODEL_BRIDGE_TOKEN: 'fake' }, redis) });
  });
  afterAll(async () => {
    await Promise.all([h.close(), off.close(), prod.close(), staging.close()]);
    redis.disconnect();
  });

  const signedIn = async (harness: Harness) => {
    const session = await newSession(harness);
    const call = (method: 'GET' | 'PUT', body?: object) =>
      harness.app.inject({ method, url: '/__dev/real-model', headers: { authorization: `Bearer ${session.accessToken}` }, ...(body ? { payload: body } : {}) });
    return { call, userId: session.user.id };
  };

  it('로그인한 계정 스스로만 바꾼다', async () => {
    const me = await signedIn(h);
    const other = await signedIn(h);
    expect((await me.call('PUT', { model: 'haiku' })).json()).toMatchObject({ model: 'haiku', until: expect.any(String) });
    expect((await me.call('GET')).json()).toMatchObject({ model: 'haiku' });
    expect((await other.call('GET')).json()).toEqual({ model: 'off' });
    expect(staging.choice(me.userId)).toBe('haiku');
    expect((await me.call('PUT', { model: 'opus' })).statusCode).toBe(400);
    expect((await me.call('PUT', { model: 'off' })).json()).toEqual({ model: 'off' });
    expect(staging.choice(me.userId)).toBeUndefined();
    expect((await h.app.inject({ method: 'PUT', url: '/__dev/real-model', payload: { model: 'haiku' } })).statusCode).toBe(401);
  });

  it('다리를 켜지 않은 서버는 켜지 못한다', async () => {
    const me = await signedIn(off);
    expect((await me.call('PUT', { model: 'sonnet' })).statusCode).toBe(409);
    expect((await me.call('PUT', { model: 'off' })).statusCode).toBe(200);
  });

  it('운영에는 경로가 없다', async () => {
    const me = await signedIn(prod);
    expect((await me.call('PUT', { model: 'haiku' })).statusCode).toBe(404);
    expect((await me.call('GET')).statusCode).toBe(404);
  });
});
