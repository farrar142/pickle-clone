// 명세 16 §6: 계정의 값 바꾸기와 나이 확인. 시각은 2026-12-21 09:00 KST.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pickles, users } from '@pickle/db';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const call = (s: Session, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object, zone = 'Asia/Seoul') =>
  h.app.inject({ method, url, headers: { ...bearer(s), 'x-time-zone': zone }, ...(payload ? { payload } : {}) });
const patch = (s: Session, body: object, zone?: string) => call(s, 'PATCH', '/v1/me', body, zone);
const me = async (s: Session) => (await call(s, 'GET', '/v1/me')).json();
const row = async (s: Session) => (await h.t.db.select().from(users).where(eq(users.id, s.user.id)))[0]!;

/** 가입을 마친 사용자. */
async function member(over: Partial<typeof users.$inferInsert> = {}): Promise<Session> {
  const s = await newSession(h);
  await h.t.db.update(users).set({ onboardingStep: 'done', name: '김하나', birthDate: '1990-05-17', country: 'KR', ...over }).where(eq(users.id, s.user.id));
  await h.t.db.insert(pickles).values({ userId: s.user.id, name: '콩이' });
  return s;
}

async function signingUp(): Promise<Session> {
  const s = await newSession(h);
  await h.t.db.update(users).set({ onboardingStep: 'profile' }).where(eq(users.id, s.user.id));
  return s;
}
const signUp = (s: Session, birthDate: string, country?: string, zone?: string) =>
  call(s, 'POST', '/v1/onboarding/profile', { name: '김하나', birthDate, ...(country ? { country } : {}) }, zone);

describe('가입의 나이 확인', () => {
  it('한국·일본은 만 16세 생일부터, 그 밖은 18세부터다', async () => {
    for (const [country, ok, young, minAge] of [['KR', '2010-12-21', '2010-12-22', 16], ['JP', '2010-12-21', '2010-12-22', 16], ['US', '2008-12-21', '2008-12-22', 18]] as const) {
      const s = await signingUp();
      const no = await signUp(s, young, country);
      expect(no.statusCode, country).toBe(400);
      expect(no.json().error).toMatchObject({ code: 'underage', minAge, message: `만 ${minAge}세부터 쓸 수 있어요` });
      expect((await row(s)).birthDate).toBeNull();
      expect((await signUp(s, ok, country)).statusCode, country).toBe(200);
      expect(await row(s)).toMatchObject({ birthDate: ok, country });
    }
  });

  it('오늘은 사용자 시간대로 센다', async () => {
    const s = await signingUp();
    expect((await signUp(s, '2008-12-21', 'US', 'America/Los_Angeles')).statusCode).toBe(400);
  });

  it('모르는 시간대를 보내면 저장한 시간대로 센다', async () => {
    const s = await signingUp();
    await h.t.db.update(users).set({ timezone: 'America/Los_Angeles' }).where(eq(users.id, s.user.id));
    expect((await signUp(s, '2008-12-21', 'US', 'No/Where')).json().error.code).toBe('underage');
  });

  it('국가를 안 보내는 옛 앱은 시간대로 기준을 고르고 그 나라를 저장한다', async () => {
    const kr = await signingUp();
    expect((await signUp(kr, '2010-12-21')).statusCode).toBe(200);
    expect((await row(kr)).country).toBe('KR');
    const other = await signingUp();
    expect((await signUp(other, '2010-12-20', undefined, 'Europe/Paris')).json().error.minAge).toBe(18);
  });

  it('가입의 이름도 40자까지, 한 줄, 불쾌한 말 없이', async () => {
    const s = await signingUp();
    for (const name of ['가'.repeat(41), '김\n하나', '씨 발']) {
      const r = await call(s, 'POST', '/v1/onboarding/profile', { name, birthDate: '1990-05-17' });
      expect(r.statusCode, name).toBe(400);
    }
  });
});

describe('PATCH /v1/me', () => {
  it('이름·피클 이름을 바꾸면 share_version 이 오른다', async () => {
    const s = await member();
    const before = (await row(s)).shareVersion;
    const r = await patch(s, { name: ' 이두리 ' });
    expect(r.json()).toMatchObject({ name: '이두리', pickleName: '콩이', country: 'KR', birthLocked: false });
    expect((await row(s)).shareVersion).toBe(before + 1);
    expect((await patch(s, { pickleName: '밤이' })).json().pickleName).toBe('밤이');
    expect((await row(s)).shareVersion).toBe(before + 2);
    await patch(s, { name: '이두리' });
    expect((await row(s)).shareVersion).toBe(before + 2);
  });

  it('길이·줄바꿈·불쾌한 말을 받지 않는다', async () => {
    const s = await member();
    for (const [body, code] of [
      [{ name: '' }, 'invalid_request'], [{ name: '가'.repeat(41) }, 'invalid_request'], [{ name: '가\u2028나' }, 'invalid_request'],
      [{ pickleName: '가'.repeat(41) }, 'invalid_request'], [{ pickleId: 'ab' }, 'invalid_request'], [{ pickleId: 'Abc' }, 'invalid_request'], [{ pickleId: 'a-b-c' }, 'invalid_request'],
      [{ name: '개새끼' }, 'offensive'], [{ pickleName: 'Fuck' }, 'offensive'], [{ pickleId: 'f_u_c_k' }, 'offensive'], [{ country: 'kor' }, 'invalid_request'], [{}, 'invalid_request'],
    ] as const) {
      const r = await patch(s, body);
      expect(r.json().error?.code, JSON.stringify(body)).toBe(code);
    }
    expect((await patch(s, { name: 'Harshit' })).statusCode).toBe(200);
  });

  it('피클 ID 는 겹치지 않고, 바꾸면 옛 ID 로 찾지 못한다', async () => {
    const [a, b, c] = [await member(), await member(), await member({ name: '박세나' })];
    const auto = (await call(b, 'GET', '/v1/contact-id')).json().contactId as string;
    expect((await patch(a, { pickleId: 'hana_01' })).json().pickleId).toBe('hana_01');
    expect((await patch(a, { pickleId: 'hana_01' })).statusCode).toBe(200);
    for (const taken of ['hana_01', auto.toLowerCase()]) {
      const r = await patch(c, { pickleId: taken });
      expect(r.statusCode, taken).toBe(409);
      expect(r.json().error.code).toBe('id_taken');
    }
    const lookup = (id: string) => call(c, 'POST', '/v1/contacts/lookup', { contactId: id });
    expect((await lookup(' Hana_01 ')).json().ownerName).toBe('김하나');
    expect((await lookup(`${auto.slice(0, 5).toLowerCase()}-${auto.slice(5)}`)).statusCode).toBe(200);
    // 여러 번 바꿔도 막지 않는다.
    for (let i = 0; i < 25; i += 1) expect((await patch(a, { pickleId: `hana_try_${i}` })).statusCode).toBe(200);
    await patch(a, { pickleId: 'hana_02' });
    expect((await lookup('hana_01')).statusCode).toBe(404);
  });

  it('생년월일·사용 국가를 바꿀 때 나이를 확인하고 모자라면 저장하지 않는다', async () => {
    const s = await member();
    expect((await patch(s, { birthDate: '2010-12-22' })).json().error).toMatchObject({ code: 'underage', minAge: 16 });
    expect((await patch(s, { birthDate: '2999-01-01' })).json().error.code).toBe('invalid_request');
    expect((await row(s)).birthDate).toBe('1990-05-17');
    const teen = await member({ birthDate: '2009-06-01', country: 'JP' });
    expect((await patch(teen, { country: 'US' })).json().error).toMatchObject({ code: 'underage', minAge: 18 });
    expect((await row(teen)).country).toBe('JP');
    expect((await patch(teen, { country: 'KR' })).statusCode).toBe(200);
  });

  it('국가가 빈 계정이 생년월일을 저장하면 나라도 저장해, 시간대가 바뀌어도 잠금이 그대로다', async () => {
    const s = await member({ birthDate: null, country: null });
    expect((await patch(s, { birthDate: '2008-05-17' })).json()).toMatchObject({ country: 'KR', birthLocked: true });
    await h.t.db.update(users).set({ timezone: 'America/Los_Angeles' }).where(eq(users.id, s.user.id));
    const r = await patch(s, { birthDate: '1990-01-01' }, 'America/Los_Angeles');
    expect(r.json().error?.code).toBe('birth_locked');
    expect((await call(s, 'GET', '/v1/me', undefined, 'America/Los_Angeles')).json().user.birthLocked).toBe(true);
  });

  it('한국의 만 19세 미만은 생년월일과 사용 국가를 바꾸지 못한다', async () => {
    const s = await member({ birthDate: '2007-12-22' });
    expect((await me(s)).user.birthLocked).toBe(true);
    for (const body of [{ birthDate: '1990-01-01' }, { country: 'US' }, { name: '새 이름', country: 'US' }]) {
      const r = await patch(s, body);
      expect(r.statusCode).toBe(403);
      expect(r.json().error.code).toBe('birth_locked');
    }
    expect((await row(s)).name).toBe('김하나');
    expect((await patch(s, { name: '새 이름' })).statusCode).toBe(200);
    const adult = await member({ birthDate: '2007-12-21' });
    expect((await me(adult)).user).toMatchObject({ birthLocked: false, country: 'KR' });
  });

  it('가입 중에는 쓸 수 없다', async () => {
    const s = await signingUp();
    expect((await patch(s, { name: '이두리' })).statusCode).toBe(409);
  });
});
