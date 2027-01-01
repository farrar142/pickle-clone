import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { improvementSamples, pickles, users } from '@pickle/db';
import { loadConfig } from '../src/config.js';
import { bearer, createHarness, newSession, TEST_ENV, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

describe('데이터와 개인 정보', () => {
  it('개선 참여는 꺼진 채 시작하고, 켠 뒤 직접 친 글만 가려 담으며, 끄면 안 쓴 표본을 지운다', async () => {
    const s = await newSession(h);
    await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, s.user.id));
    await h.t.db.insert(pickles).values({ userId: s.user.id, name: '피클' });
    const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
    const say = (text: string, n: number) => call('POST', '/v1/messages', { text, clientId: `00000000-0000-4000-8000-00000000000${n}` });
    const samples = async () => (await h.t.db.select().from(improvementSamples).where(eq(improvementSamples.userId, s.user.id))).map((r) => r.text).sort();

    expect((await call('GET', '/v1/privacy')).json().improve).toBe(false);
    expect((await say('켜기 전의 말', 1)).statusCode).toBe(200);
    expect((await call('PUT', '/v1/privacy/improve', { on: true })).statusCode).toBe(204);
    await say('비밀번호는 abc123! 이고 카드는 4111 1111 1111 1111', 2);
    expect(await samples()).toEqual(['비밀번호는 •••• 이고 카드는 [가림]']);
    await h.t.db.update(improvementSamples).set({ usedAt: new Date() }).where(eq(improvementSamples.userId, s.user.id));
    await say('저녁 뭐 먹지', 3);
    expect(await samples()).toHaveLength(2);
    await call('PUT', '/v1/privacy/improve', { on: false });
    expect(await samples()).toEqual(['비밀번호는 •••• 이고 카드는 [가림]']);
  });

  it('요청 메일과 정책 주소는 설정에서 오고 꼴이 틀리면 쓰지 않는다', () => {
    const base = { ...TEST_ENV };
    const ok = loadConfig({ ...base, PRIVACY_EMAIL: 'help@example.com', PRIVACY_POLICY_URL: 'https://example.com/privacy' });
    expect([ok.privacyEmail, ok.privacyPolicyUrl]).toEqual(['help@example.com', 'https://example.com/privacy']);
    const bad = loadConfig({ ...base, PRIVACY_EMAIL: '메일 아님', PRIVACY_POLICY_URL: 'http://example.com' });
    expect([bad.privacyEmail, bad.privacyPolicyUrl]).toEqual([null, null]);
  });
});
