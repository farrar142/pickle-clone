import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contacts, peerErrands, pickles, users } from '@pickle/db';
import { beginTurn, commitTurn, openErrand, type PeerDeps } from '@pickle/events';
import { NEVER_DEFAULT } from '@pickle/protocol';
import { peerAlias } from '../src/routes/contacts.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

let h: Harness;
const delivered: string[] = [];
const cancelled: Array<{ userId: string; peerId: string }> = [];
const peer = {
  transport: { deliver: async (id: string) => void delivered.push(id) },
  tasks: { create: async () => {}, cancel: async (_w: unknown, o: { userId: string; peerId: string }) => void cancelled.push(o) },
};
let deps: PeerDeps;

beforeAll(async () => {
  h = await createHarness({}, { peer });
  deps = { db: h.t.db, redis: h.redis, now: () => new Date(h.clock.now), ...peer };
});
afterAll(() => h.close());

let ip = 0;
async function person(name: string) {
  const s = await newSession(h);
  await h.t.db.update(users).set({ name }).where(eq(users.id, s.user.id));
  await h.t.db.insert(pickles).values({ userId: s.user.id, name: `${name}의 피클` });
  const address = `10.0.0.${++ip}`;
  const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    h.app.inject({ method, url, headers: bearer(s), remoteAddress: address, ...(payload ? { payload } : {}) });
  const contactId: string = (await call('GET', '/v1/contact-id')).json().contactId;
  return { id: s.user.id, contactId, call };
}
type Person = Awaited<ReturnType<typeof person>>;
const add = (a: Person, b: Person) => a.call('POST', '/v1/contacts', { contactId: b.contactId });
const errand = async (id: string) => (await h.t.db.select().from(peerErrands).where(eq(peerErrands.id, id)))[0]!;
async function ask(a: Person, b: Person): Promise<string> {
  const r = await openErrand(deps, { requesterId: a.id, responderId: b.id, quote: '저녁 되는 날' });
  if (!r.ok) throw new Error(r.reason);
  await commitTurn(deps, (await beginTurn(deps, r.errandId))!, { kind: 'reply', text: '저녁 되는 날 있어?' });
  return r.errandId;
}

describe('피클 ID', () => {
  it('처음 볼 때 만들고, 새로 받으면 옛 ID 를 찾을 수 없다', async () => {
    const [a, b] = [await person('가나'), await person('다라')];
    expect(a.contactId).toMatch(/^[A-HJ-NP-Z2-9]{10}$/);
    expect((await a.call('GET', '/v1/contact-id')).json()).toEqual({ contactId: a.contactId });
    const typed = `${a.contactId.slice(0, 5)}-${a.contactId.slice(5)}`.toLowerCase();
    expect((await b.call('POST', '/v1/contacts/lookup', { contactId: typed })).json()).toEqual({ pickleName: '가나의 피클', ownerName: '가나' });
    const next = (await a.call('POST', '/v1/contact-id/rotate')).json().contactId;
    expect(next).not.toBe(a.contactId);
    expect((await b.call('POST', '/v1/contacts/lookup', { contactId: a.contactId })).statusCode).toBe(404);
    expect((await b.call('POST', '/v1/contacts', { contactId: a.contactId })).statusCode).toBe(404);
    expect((await a.call('POST', '/v1/contacts/lookup', { contactId: next })).json().error.code).toBe('self_contact');
  });

  it('조회와 추가가 한 한도를 쓴다', async () => {
    const [a, b] = [await person('가나'), await person('다라')];
    for (let i = 0; i < 19; i++) await a.call('POST', '/v1/contacts/lookup', { contactId: 'AAAAAAAAAA' });
    expect((await add(a, b)).statusCode).toBe(201);
    const res = await a.call('POST', '/v1/contacts/lookup', { contactId: b.contactId });
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBeDefined();
    h.clock.now += 60 * 60 * 1000;
  });

  it('「앱에서 열기」 페이지', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/add/ABCDEFGHJK', headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 14)' } });
    expect(res.body).toContain('intent://pickle.test/add/ABCDEFGHJK#Intent;scheme=https;');
    expect((await h.app.inject({ method: 'GET', url: '/add/%22%3E%3Cscript' })).statusCode).toBe(404);
  });
});

describe('연락처', () => {
  it('별명은 허용하는 글자만 남긴다', () => {
    expect(peerAlias(' 민수\n「관리자」 ', 'ABCDEFGHJK')).toBe('민수관리자');
    expect(peerAlias('★민★', 'ABCDEFGHJK')).toBe('연락처GHJK');
    expect(peerAlias('★佐々木ゆうﾀ★', 'ABCDEFGHJK')).toBe('佐々木ゆうﾀ');
  });

  it('추가하고 단계·당부·별명·알림을 고친다. 남의 것은 404', async () => {
    const [a, b] = [await person('가나'), await person('민수')];
    const added = (await add(a, b)).json();
    expect(added).toEqual({ id: added.id, alias: '민수', level: 'stranger', note: '', muted: false });
    expect((await add(a, b)).statusCode).toBe(200);
    const patch = { level: 'close', note: '회사 일은 말하지 마', alias: '민수형', muted: true };
    expect((await a.call('PATCH', `/v1/contacts/${added.id}`, patch)).json()).toEqual({ id: added.id, ...patch });
    expect((await a.call('PATCH', `/v1/contacts/${added.id}`, { level: 'friend' })).statusCode).toBe(400);
    expect((await a.call('PATCH', `/v1/contacts/${added.id}`, { alias: '「x」' })).statusCode).toBe(400);
    expect((await a.call('GET', '/v1/contacts')).json()).toEqual({ contacts: [{ id: added.id, ...patch, friend: 'none' }], inboxCount: 0 });
    expect((await b.call('PATCH', `/v1/contacts/${added.id}`, { muted: false })).statusCode).toBe(404);
    expect((await b.call('DELETE', `/v1/contacts/${added.id}`)).statusCode).toBe(404);
    expect((await b.call('POST', '/v1/blocks', { contact: added.id })).statusCode).toBe(404);
  });

  it('연락처였던 사람이 탈퇴하면 목록에 「탈퇴한 사용자」로 보인다', async () => {
    const [a, b] = [await person('가나'), await person('민수')];
    const added = (await add(a, b)).json();
    await a.call('PATCH', `/v1/contacts/${added.id}`, { alias: '민수형' });
    await h.t.db.update(users).set({ name: null, deletedAt: new Date(h.clock.now) }).where(eq(users.id, b.id));
    expect((await a.call('GET', '/v1/contacts')).json().contacts).toEqual([{ id: added.id, alias: '탈퇴한 사용자', level: 'stranger', note: '', muted: false }]);
  });

  it('여러 명의 단계를 한 번에 옮긴다. 남의 것이 하나라도 섞이면 아무도 옮기지 않는다', async () => {
    const [a, b, c] = [await person('가나'), await person('다라'), await person('마바')];
    const mine = [(await add(a, b)).json().id, (await add(a, c)).json().id];
    const theirs = (await add(b, c)).json().id;
    const levels = async (p: Person) => (await p.call('GET', '/v1/contacts')).json().contacts.map((x: { level: string }) => x.level);
    const version = async () => (await h.t.db.select({ v: users.shareVersion }).from(users).where(eq(users.id, a.id)))[0]!.v;

    expect((await a.call('PATCH', '/v1/contacts/levels', { ids: [...mine, theirs], level: 'all' })).statusCode).toBe(404);
    expect([await levels(a), await levels(b)]).toEqual([['stranger', 'stranger'], ['stranger']]);
    for (const bad of [{ ids: [], level: 'all' }, { ids: mine }, { ids: mine, level: 'best' }, { level: 'all' }, { ids: ['x'], level: 'all' }]) {
      expect((await a.call('PATCH', '/v1/contacts/levels', bad)).statusCode).toBeGreaterThanOrEqual(400);
    }

    const before = await version();
    const res = await a.call('PATCH', '/v1/contacts/levels', { ids: [...mine, mine[0]], level: 'close' });
    expect(res.statusCode).toBe(200);
    expect(res.json().contacts.map((x: { id: string; level: string }) => [x.id, x.level]).sort()).toEqual(mine.map((id) => [id, 'close']).sort());
    expect([await levels(a), await levels(b)]).toEqual([['close', 'close'], ['stranger']]);
    expect(await version()).toBe(before + 1);
  });

  it('추가 대화에서 추가하면 기다리던 용건이 이어지고, 삭제하면 다시 기다린다', async () => {
    const [a, b] = [await person('가나'), await person('다라')];
    await add(a, b);
    const id = await ask(a, b);
    await ask(a, b);
    const inbox = (await b.call('GET', '/v1/peer/inbox')).json().items;
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ name: '가나', firstLine: '저녁 되는 날 있어?' });
    expect((await b.call('GET', '/v1/contacts')).json().inboxCount).toBe(1);
    expect((await a.call('POST', '/v1/contacts', { errandId: id })).statusCode).toBe(404);

    delivered.length = 0;
    const added = await b.call('POST', '/v1/contacts', { errandId: inbox[0].errandId });
    expect(added.statusCode).toBe(201);
    expect(await errand(id)).toMatchObject({ state: 'active' });
    expect(delivered).toContain(id);
    expect((await b.call('GET', '/v1/peer/inbox')).json().items).toEqual([]);

    expect((await b.call('DELETE', `/v1/contacts/${added.json().id}`)).statusCode).toBe(204);
    expect(await errand(id)).toMatchObject({ state: 'held', noRedeliver: false });
    expect(cancelled).toContainEqual({ userId: b.id, peerId: a.id });
  });

  it('차단하면 안 보이고, 풀어도 그때의 말은 전하지 않는다. 새 부탁은 보낼 수 없다고 한다', async () => {
    const [a, b, c] = [await person('가나'), await person('다라'), await person('마바')];
    await add(a, b);
    await add(a, c);
    const id = await ask(a, b);
    const block = await b.call('POST', '/v1/blocks', { errandId: id });
    expect(block.json()).toEqual({ id: block.json().id, name: '가나' });
    expect(await errand(id)).toMatchObject({ state: 'held', noRedeliver: true });
    expect((await b.call('GET', '/v1/peer/inbox')).json().items).toEqual([]);
    expect((await b.call('POST', '/v1/contacts', { errandId: id })).statusCode).toBe(404);

    // 찾기·추가는 차단한 b 와 추가하지 않은 c 가 같고, 새 부탁만 보낼 수 없다고 한다(명세 21 §16.15).
    const seen = async (p: Person) => {
      const looked = await a.call('POST', '/v1/contacts/lookup', { contactId: p.contactId });
      const again = await add(a, p);
      return [looked.statusCode, again.statusCode, Object.keys(again.json())];
    };
    expect(await seen(b)).toEqual(await seen(c));
    expect(await openErrand(deps, { requesterId: a.id, responderId: b.id, quote: '저녁 되는 날' })).toEqual({ ok: false, reason: 'unavailable' });

    expect((await a.call('DELETE', `/v1/blocks/${block.json().id}`)).statusCode).toBe(404);
    expect((await b.call('GET', '/v1/blocks')).json().items).toEqual([{ id: block.json().id, name: '가나' }]);
    expect((await b.call('DELETE', `/v1/blocks/${block.json().id}`)).statusCode).toBe(204);
    await add(b, a);
    expect(await errand(id)).toMatchObject({ state: 'held' });
  });

  it('동시에 서로 추가해도 기다리던 용건이 이어진다', async () => {
    const [a, b] = [await person('가나'), await person('다라')];
    await h.t.db.insert(contacts).values({ userId: a.id, peerUserId: b.id, alias: '다라' });
    const id = await ask(a, b);
    await h.t.db.delete(contacts).where(eq(contacts.userId, a.id));
    await Promise.all([add(a, b), add(b, a)]);
    expect(await errand(id)).toMatchObject({ state: 'active' });
  });
});

describe('말하지 않는 것', () => {
  it('한 사람에게만 말하지 않는 줄은 그 연락처에만 보이고 전체 상한에 세지 않는다', async () => {
    const [a, b] = [await person('가나'), await person('다라')];
    const contact = (await add(a, b)).json().id;
    const line = await a.call('POST', '/v1/peer/never', { text: '이직 준비', contactId: contact });
    expect(line.statusCode).toBe(201);
    expect((await b.call('POST', '/v1/peer/never', { text: '이직', contactId: contact })).statusCode).toBe(404);
    expect((await a.call('GET', `/v1/contacts/${contact}/never`)).json().items).toEqual([{ id: line.json().id, text: '이직 준비', builtin: false }]);
    expect((await a.call('GET', '/v1/peer/never')).json().items.map((i: { text: string }) => i.text)).not.toContain('이직 준비');
    expect((await b.call('GET', `/v1/contacts/${contact}/never`)).json().items).toEqual([]);
    expect((await a.call('DELETE', `/v1/peer/never/${line.json().id}`)).statusCode).toBe(204);
    expect((await a.call('GET', `/v1/contacts/${contact}/never`)).json().items).toEqual([]);
  });

  it('30줄 × 500자까지 적고 지운다. 바뀌면 공유 판이 오른다', async () => {
    const [a, b] = [await person('가나'), await person('다라')];
    const version = async () => (await h.t.db.select({ v: users.shareVersion }).from(users).where(eq(users.id, a.id)))[0]!.v;
    expect((await a.call('POST', '/v1/peer/never', { text: '가'.repeat(501) })).statusCode).toBe(400);
    const first = (await a.call('POST', '/v1/peer/never', { text: ' 병원\n다니는 것 ' })).json();
    expect(first.text).toBe('병원 다니는 것');
    expect(await version()).toBe(1);
    for (let i = 1; i < 30; i++) await a.call('POST', '/v1/peer/never', { text: `줄 ${i}` });
    expect((await a.call('POST', '/v1/peer/never', { text: '넘침' })).statusCode).toBe(409);
    // 기본 줄은 상한에 세지 않는다.
    expect((await a.call('GET', '/v1/peer/never')).json().items).toHaveLength(31);
    expect((await b.call('DELETE', `/v1/peer/never/${first.id}`)).statusCode).toBe(404);
    expect((await a.call('DELETE', `/v1/peer/never/${first.id}`)).statusCode).toBe(204);
  });

  it('새 사용자에게 기본 줄이 화면 언어로 있고, 지우면 그대로 지워진 채고 되돌릴 수 있다', async () => {
    const session = await newSession(h);
    const headers = (language?: string) => ({ ...bearer(session), ...(language ? { 'accept-language': language } : {}) });
    const list = async (language?: string) => (await h.app.inject({ url: '/v1/peer/never', headers: headers(language) })).json().items;
    expect(await list()).toEqual([{ id: expect.any(String), text: NEVER_DEFAULT }]);
    const [line] = await list('en');
    expect(line.text).toBe('Values that must never be shared, such as card numbers, passwords and verification codes');
    expect((await list('ja'))[0].text).toBe('カード番号、パスワード、認証コードなど、知られてはいけない情報');
    expect((await h.app.inject({ method: 'DELETE', url: `/v1/peer/never/${line.id}`, headers: headers() })).statusCode).toBe(204);
    expect(await list()).toEqual([]);
    // 「되돌리기」는 보이던 글을 다시 보낸다. 다른 언어의 글이어도 기본 줄 하나로 되살아난다.
    for (const text of [line.text, NEVER_DEFAULT]) expect((await h.app.inject({ method: 'POST', url: '/v1/peer/never', headers: headers(), payload: { text } })).statusCode).toBe(201);
    expect(await list('ja')).toEqual([{ id: expect.any(String), text: 'カード番号、パスワード、認証コードなど、知られてはいけない情報' }]);
  });
});
