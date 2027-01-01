import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pickles, users } from '@pickle/db';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

describe('온보딩', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  const post = (path: string, s: Session, payload: unknown) =>
    h.app.inject({ method: 'POST', url: `/v1/onboarding/${path}`, headers: bearer(s), payload: payload as object });
  const me = async (s: Session) => (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json();
  const terms = (s: Session) => post('terms', s, { termsVersion: '2026-12-21' });
  const profile = (s: Session) => post('profile', s, { name: '김하나', birthDate: '1990-05-17' });
  const pickleName = (s: Session, name = '콩이') => post('pickle-name', s, { name });
  const setStep = (s: Session, step: string) => h.t.db.update(users).set({ onboardingStep: step }).where(eq(users.id, s.user.id));

  it('GET /v1/me 는 인증이 필요하다', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/v1/me' })).statusCode).toBe(401);
  });

  it('정상 흐름: terms → profile → pickle_name → setting, /v1/me 가 단계·피클 이름을 보여준다', async () => {
    const s = await newSession(h);
    expect(await me(s)).toMatchObject({ onboardingStep: 'terms', pickle: null, user: { id: s.user.id, name: null } });

    expect((await terms(s)).json()).toEqual({ onboardingStep: 'profile' });
    const [u1] = await h.t.db.select().from(users).where(eq(users.id, s.user.id));
    expect(u1).toMatchObject({ termsVersion: '2026-12-21', termsAgreedAt: new Date(h.clock.now) });

    expect((await profile(s)).json()).toEqual({ onboardingStep: 'pickle_name' });
    expect(await me(s)).toMatchObject({ onboardingStep: 'pickle_name', user: { name: '김하나', birthDate: '1990-05-17' } });

    expect((await pickleName(s)).json()).toEqual({ onboardingStep: 'setting' });
    expect(await me(s)).toMatchObject({ onboardingStep: 'setting', pickle: { name: '콩이', autonomy: null, speechStyle: 'polite', readyAt: null } });
    expect(h.setups).toContain(s.user.id);
  });

  it('순서를 어긴 호출은 409 와 현재 단계', async () => {
    const s = await newSession(h);
    for (const call of [() => profile(s), () => pickleName(s)]) {
      const res = await call();
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toMatchObject({ code: 'onboarding_step_mismatch', currentStep: 'terms' });
    }
    await terms(s);
    const again = await terms(s);
    expect(again.statusCode).toBe(409);
    expect(again.json().error.currentStep).toBe('profile');
    expect((await pickleName(s)).json().error.currentStep).toBe('profile');
    await profile(s);
    expect((await profile(s)).json().error.currentStep).toBe('pickle_name');
    await pickleName(s);
    const late = await pickleName(s);
    expect(late.statusCode).toBe(409);
    expect(late.json().error.currentStep).toBe('setting');
  });

  it('피클은 한 개만: 중복·동시 호출에도 레코드 하나, 세팅 큐도 한 번', async () => {
    const s = await newSession(h);
    await terms(s);
    await profile(s);
    const rs = await Promise.all([pickleName(s, '가'), pickleName(s, '나'), pickleName(s, '다')]);
    expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 409, 409]);
    expect(await h.t.db.select().from(pickles).where(eq(pickles.userId, s.user.id))).toHaveLength(1);
    expect(h.setups.filter((id) => id === s.user.id)).toHaveLength(1);
  });

  it('세팅 중 화면은 /v1/me 의 pickle.readyAt 으로 끝을 안다', async () => {
    const s = await newSession(h);
    await terms(s);
    await profile(s);
    await pickleName(s);
    const readyAt = new Date(h.clock.now);
    await h.t.db.update(pickles).set({ readyAt }).where(eq(pickles.userId, s.user.id));
    await setStep(s, 'autonomy');
    expect(await me(s)).toMatchObject({ onboardingStep: 'autonomy', pickle: { readyAt: readyAt.toISOString() } });
  });

  it('입력 검사: 빈 값·긴 값·없는 날짜·미래 날짜는 400, 단계는 그대로', async () => {
    const s = await newSession(h);
    expect((await post('terms', s, {})).statusCode).toBe(400);
    await terms(s);
    for (const body of [
      { name: '', birthDate: '1990-05-17' },
      { name: 'a'.repeat(51), birthDate: '1990-05-17' },
      { name: '하나', birthDate: '1990-02-30' },
      { name: '하나', birthDate: '2999-01-01' },
      { name: '하나', birthDate: '90-05-17' },
      { name: '하나' },
    ]) {
      expect((await post('profile', s, body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect((await me(s)).onboardingStep).toBe('profile');
    await profile(s);
    expect((await pickleName(s, '  ')).statusCode).toBe(400);
    expect((await pickleName(s, 'x'.repeat(41))).statusCode).toBe(400);
    expect((await me(s)).onboardingStep).toBe('pickle_name');
  });

  it('지금 약관 판이 아니면 400 이고 단계는 그대로', async () => {
    const s = await newSession(h);
    expect((await post('terms', s, { termsVersion: 'anything' })).statusCode).toBe(400);
    expect((await me(s)).onboardingStep).toBe('terms');
  });

  it('인증 없이는 401', async () => {
    expect((await h.app.inject({ method: 'POST', url: '/v1/onboarding/terms', payload: { termsVersion: 'x' } })).statusCode).toBe(401);
  });
});
