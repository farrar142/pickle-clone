import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { cards, pickles, users } from '@pickle/db';
import { offerIntroDraft } from '@pickle/core/profile/intro.js';
import { DRAFT_PROFILE_INTRO, profileFeature } from '@pickle/core/profile/feature.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC', 'base64');

async function person(name: string) {
  const s = await newSession(h);
  await h.t.db.update(users).set({ name, onboardingStep: 'done' }).where(eq(users.id, s.user.id));
  await h.t.db.insert(pickles).values({ userId: s.user.id, name: `${name}의 피클` });
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object | Buffer) =>
    h.app.inject({ method, url, headers: { ...bearer(s), ...(Buffer.isBuffer(payload) ? { 'content-type': 'image/png' } : {}) }, ...(payload ? { payload } : {}) });
  const profile = (await call('GET', '/v1/profile')).json() as { version: number; link: string };
  return { id: s.user.id, call, profile, publicId: profile.link.split('/u/')[1]! };
}

const edit = (version: number, bio: string) => ({ version, name: '가나', pronouns: '그', bio, lightIntro: '안녕' });

describe('계정 프로필', () => {
  it('저장하고, 앞 버전의 저장은 덮지 않고 알린다. 링크에는 내부 번호가 없다', async () => {
    const a = await person('가나');
    expect(a.profile.link).toMatch(/\/u\/[A-Za-z0-9_-]{12}$/);
    expect(a.profile.link).not.toContain(a.id);
    const saved = await a.call('PUT', '/v1/profile', edit(a.profile.version, '첫 소개'));
    expect(saved.json()).toMatchObject({ bio: '첫 소개', version: a.profile.version + 1 });
    const stale = await a.call('PUT', '/v1/profile', edit(a.profile.version, '늦은 소개'));
    expect(stale.json().error.code).toBe('profile_conflict');
    expect((await a.call('GET', '/v1/profile')).json().bio).toBe('첫 소개');
    // 계정 화면에서 이름을 바꿔도 앞 버전의 저장은 충돌이다.
    const version = (await a.call('GET', '/v1/profile')).json().version as number;
    expect((await a.call('PATCH', '/v1/me', { name: '새 이름' })).statusCode).toBe(200);
    expect((await a.call('PUT', '/v1/profile', edit(version, '늦은 소개'))).statusCode).toBe(409);
  });

  it('사진을 올리면 남이 보고, 버전이 다르면 바뀌지 않는다', async () => {
    const [a, b] = [await person('가나'), await person('다라')];
    expect((await a.call('PUT', `/v1/profile/photo?version=${a.profile.version}`, PNG)).json().hasPhoto).toBe(true);
    expect((await a.call('PUT', `/v1/profile/photo?version=${a.profile.version}`, PNG)).statusCode).toBe(409);
    const got = await b.call('GET', `/v1/users/${a.publicId}/photo`);
    expect(got.headers['content-type']).toBe('image/png');
    expect((await a.call('PUT', `/v1/profile/photo?version=${a.profile.version + 1}`, Buffer.from('<svg/>'))).statusCode).toBe(400);
  });

  it('남의 프로필을 보고 팔로우한다. 차단·정지·삭제·없는 프로필은 같은 답이다', async () => {
    const [a, b] = [await person('가나'), await person('다라')];
    const url = `/v1/users/${b.publicId}`;
    expect((await a.call('GET', `${url}/profile`)).json()).toMatchObject({ name: '다라', following: false, self: false });
    expect((await a.call('PUT', `${url}/follow`)).statusCode).toBe(204);
    expect((await a.call('PUT', `${url}/follow`)).statusCode).toBe(204);
    expect((await a.call('GET', `${url}/profile`)).json().following).toBe(true);
    await a.call('DELETE', `${url}/follow`);
    expect((await a.call('GET', `${url}/profile`)).json().following).toBe(false);

    const gone = async () => {
      const r = await a.call('GET', `${url}/profile`);
      return [r.statusCode, r.json().error.code];
    };
    const missing = await a.call('GET', '/v1/users/AAAAAAAAAAAA/profile');
    expect([missing.statusCode, missing.json().error.code]).toEqual([404, 'profile_unavailable']);
    for (const state of [{ suspendedAt: new Date() }, { deletingAt: new Date() }, { deletedAt: new Date() }]) {
      await h.t.db.update(users).set(state).where(eq(users.id, b.id));
      expect(await gone()).toEqual([404, 'profile_unavailable']);
      await h.t.db.update(users).set({ suspendedAt: null, deletingAt: null, deletedAt: null }).where(eq(users.id, b.id));
    }
    // 차단은 어느 쪽이 해도 같다.
    const contactId = (await a.call('GET', '/v1/contact-id')).json().contactId as string;
    await b.call('POST', '/v1/contacts', { contactId });
    const [listed] = (await b.call('GET', '/v1/contacts')).json().contacts as Array<{ id: string }>;
    expect((await b.call('POST', '/v1/blocks', { contact: listed!.id })).statusCode).toBeLessThan(300);
    expect(await gone()).toEqual([404, 'profile_unavailable']);
    expect((await a.call('PUT', `${url}/follow`)).statusCode).toBe(404);
  });

  it('소개 초안은 고르기 전에는 저장하지 않는다. 그사이 바뀌었으면 알리고 다시 눌러야 바꾼다', async () => {
    const a = await person('가나');
    const card = async () => (await h.t.db.select().from(cards).where(eq(cards.userId, a.id))).map((c) => c.state as { actionId: string; version: number; status: string; statusText: string | null });
    await offerIntroDraft(h.t.db, h.redis, { userId: a.id, bio: '첫 초안', lightIntro: '' });
    await offerIntroDraft(h.t.db, h.redis, { userId: a.id, bio: '새 초안', lightIntro: '' });
    const states = await card();
    expect(states.map((s) => s.status).sort()).toEqual(['dismissed', 'open']);
    const open = states.find((s) => s.status === 'open')!;
    expect((await a.call('GET', '/v1/profile')).json().bio).toBe('');

    await a.call('PUT', '/v1/profile', edit(a.profile.version, '내가 쓴 소개'));
    const warned = await a.call('POST', `/v1/profile/drafts/${open.actionId}/apply`, { version: open.version });
    expect(warned.json().error.code).toBe('profile_conflict');
    expect((await a.call('GET', '/v1/profile')).json().bio).toBe('내가 쓴 소개');
    const again = (await card()).find((s) => s.status === 'open')!;
    expect(again.statusText).toContain('다시 누르면');
    expect((await a.call('POST', `/v1/profile/drafts/${again.actionId}/apply`, { version: again.version })).statusCode).toBe(204);
    expect((await a.call('GET', '/v1/profile')).json()).toMatchObject({ bio: '새 초안', lightIntro: '안녕' });

    await offerIntroDraft(h.t.db, h.redis, { userId: a.id, bio: '버릴 초안', lightIntro: '' });
    const last = (await card()).find((s) => s.status === 'open')!;
    expect((await a.call('POST', `/v1/profile/drafts/${last.actionId}/discard`, { version: last.version })).statusCode).toBe(204);
    expect((await a.call('GET', '/v1/profile')).json().bio).toBe('새 초안');
  });

  it('「앱에서 열기」 페이지', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/u/AAAAAAAAAAAA', headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14)' } });
    expect(res.body).toContain('intent://pickle.test/u/AAAAAAAAAAAA#Intent;scheme=https;');
  });
});

describe('소개 초안 도구', () => {
  it('카드를 띄울 뿐 프로필은 그대로다', async () => {
    const a = await person('가나');
    const tools = await profileFeature.chatTools!({ db: h.t.db, redis: h.redis } as never, { userId: a.id, messageId: a.id, userText: '소개 써 줘' });
    const call = { toolCallId: '1', toolName: DRAFT_PROFILE_INTRO, input: { bio: '도구 초안' } };
    expect((await tools!.run([call] as never))[0]).toMatchObject({ ok: true });
    const [row] = await h.t.db.select().from(cards).where(eq(cards.userId, a.id));
    expect(row!.state).toMatchObject({ bio: '도구 초안', status: 'open' });
    expect((await a.call('GET', '/v1/profile')).json().bio).toBe('');
  });
});
