import { randomBytes, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cards, messages, permissionRequests, tasks, users, vaultCardSites, vaultItems, vaultKeys, vaultOneTime } from '@pickle/db';
import { applyPermissionAnswerTx, createTaskCard, createVaultCardTx } from '@pickle/events';
import { cardSiteBindBytes, itemBindBytes, itemSiteBindBytes, keyProofBytes, type VaultForm, type VaultRequestData } from '@pickle/vault';
import { deviceKeys, fakeRecord, FakeLoginStateStore, FakeSecretVault, FakeUseLogReader, signed, type DeviceKeys } from '@pickle/vault/testing';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';
import { TestWs } from './wsClient.js';

let h: Harness;
let base: string;
const secrets = new FakeSecretVault();
const loginStates = new FakeLoginStateStore();
const logs = new FakeUseLogReader();

beforeAll(async () => {
  h = await createHarness({}, { vault: { secrets, loginStates, logs } });
  await h.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = h.app.server.address();
  base = `ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterAll(async () => {
  await h.close();
});

const call = (s: Session, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
  h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });

const sign = (d: DeviceKeys, bytes: Uint8Array) => signed(d, '', bytes).sig;
const sessionIdOf = (s: Session) => (JSON.parse(Buffer.from(s.accessToken.split('.')[1]!, 'base64url').toString()) as { sid: string }).sid;
const emptyState = { cookies: [], origins: [] };

async function registerKey(s: Session) {
  const d = deviceKeys(randomBytes(32));
  const { challenge } = (await call(s, 'POST', '/v1/vault/key/challenge', {})).json() as { challenge: string };
  const keys = { signPk: d.signPk.toString('base64url'), logPk: d.logPk.toString('base64url') };
  const body = { ...keys, challenge, proof: sign(d, keyProofBytes({ userId: s.user.id, challenge, ...keys })) };
  return { d, body, res: await call(s, 'POST', '/v1/vault/key', body) };
}

/** 키까지 올린 새 사용자. */
async function userWithKey() {
  const s = await newSession(h);
  const { d, res } = await registerKey(s);
  expect(res.statusCode).toBe(200);
  return { s, d, keyId: d.keyId };
}
type Owner = Awaited<ReturnType<typeof userWithKey>>;

function loginBody({ s, d, keyId }: Owner, o: { site?: string; username?: string; totp?: boolean } = {}) {
  const site = o.site ?? 'shop.example';
  const record = fakeRecord({ id: `fake-record-${randomUUID()}`, userId: s.user.id, keyId });
  const totpRecord = o.totp ? fakeRecord({ id: `fake-totp-${randomUUID()}`, userId: s.user.id, keyId, kind: 'vault_totp' }) : undefined;
  const bind = sign(d, itemBindBytes({ userId: s.user.id, recordIds: [record.id, ...(totpRecord ? [totpRecord.id] : [])], sites: [site], allowPlain: false }));
  return { kind: 'login' as const, site, username: o.username ?? 'user@example.com', record, ...(totpRecord ? { totpRecord } : {}), bind };
}

/** 입력을 기다리는 작업 하나(작업 카드 + 입력 카드). */
async function waiting(userId: string, form: VaultForm, site: string | null = form === 'login' ? 'shop.example' : null, extra: Partial<VaultRequestData> = {}) {
  const [task] = await h.t.db.insert(tasks).values({ userId, title: '로그인', status: 'awaiting_permission' }).returning({ id: tasks.id });
  const taskCard = await createTaskCard(h.t.db, h.redis, { userId, taskId: task!.id, state: { title: '로그인', status: 'awaiting_permission', currentLabel: '입력을 기다리는 중', startedAt: null, finishedAt: null, steps: [] } });
  const vault: VaultRequestData = { form, site, label: null, once: false, result: null, ...extra };
  const [req] = await h.t.db
    .insert(permissionRequests)
    .values({ userId, taskId: task!.id, callId: 'call-1', emoji: '🔐', title: '로그인', rows: [], options: [{ id: 'stop', label: '그만두기', declines: true }], holdUntil: new Date(), kind: 'vault', vault })
    .returning({ id: permissionRequests.id });
  const state = { requestId: req!.id, form, site, label: null, once: false, status: 'open', doneText: null };
  const { card } = await h.t.db.transaction((tx) => createVaultCardTx(tx, { userId, taskId: task!.id, requestId: req!.id, state }));
  return { taskId: task!.id, requestId: req!.id, cardId: card.cardId, taskCardId: taskCard.cardId };
}

const stateOf = async (cardId: string) => (await h.t.db.select().from(cards).where(eq(cards.id, cardId)))[0]!.state as Record<string, unknown>;
const requestOf = async (id: string) => (await h.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, id)))[0]!;
const itemsOf = (userId: string) => h.t.db.select().from(vaultItems).where(eq(vaultItems.userId, userId));
const complete = (s: Session, requestId: string, body: object) => call(s, 'POST', `/v1/vault/requests/${requestId}/complete`, body);
const dismiss = (s: Session, requestId: string, reason: string) => call(s, 'POST', `/v1/vault/requests/${requestId}/dismiss`, { reason });
const resumesOf = (requestId: string) => h.resumes.filter((r) => r.requestId === requestId);

it('vault API 는 직접 조작 요청을 받지 않는다', async () => {
  const s = await newSession(h);
  const w = await waiting(s.user.id, 'login');
  await h.t.db.update(permissionRequests).set({ kind: 'takeover', vault: null, takeover: { host: 'shop.example', reason: '캡차', openedAt: null, capAt: new Date().toISOString(), session: 0, result: null } }).where(eq(permissionRequests.id, w.requestId));
  expect((await dismiss(s, w.requestId, 'closed')).statusCode).toBe(404);
  expect((await complete(s, w.requestId, {})).statusCode).toBe(404);
  expect((await requestOf(w.requestId)).status).toBe('open');
});

describe('보관소가 없는 배포', () => {
  // DB 복제와 앱 만들기는 시험 한도(5초)가 아니라 준비 한도에 둔다. 느린 러너에서 시간 초과가 났다.
  let bare: Awaited<ReturnType<typeof createHarness>>;
  beforeAll(async () => {
    bare = await createHarness();
  });
  afterAll(() => bare.close());

  it('404 vault_unavailable', async () => {
    const s = await newSession(bare);
    const res = await bare.app.inject({ method: 'GET', url: '/v1/vault', headers: bearer(s) });
    expect([res.statusCode, res.json().error.code]).toEqual([404, 'vault_unavailable']);
  });
});

describe('키', () => {
  it('key_id 는 서버가 sign_pk 에서 계산하고 GET 에 보인다', async () => {
    const { s, d, keyId } = await userWithKey();
    const view = (await call(s, 'GET', '/v1/vault')).json();
    expect(view).toMatchObject({ key: { keyId, signPk: d.signPk.toString('base64url') }, access: { until: null }, items: [] });
    expect(view.nodes).toHaveLength(1);
  });

  it('challenge 는 한 번만 쓰고, 남의 challenge 는 bad_proof', async () => {
    const s = await newSession(h);
    const first = await registerKey(s);
    expect((await call(s, 'POST', '/v1/vault/key', first.body)).json().error.code).toBe('bad_proof');
    const other = await newSession(h);
    expect((await call(other, 'POST', '/v1/vault/key', first.body)).json().error.code).toBe('bad_proof');
  });

  it('키를 바꾸려면 5분 안의 새 로그인이 필요하고, 옛 항목과 로그인 상태를 지운다', async () => {
    const owner = await userWithKey();
    const { s } = owner;
    await call(s, 'POST', '/v1/vault/items', loginBody(owner));
    await loginStates.save({ userId: s.user.id, keyId: owner.keyId, domain: 'shop.example', state: emptyState });
    const fresh = `pickle:fresh-login:${sessionIdOf(s)}`;

    // 새 로그인 표시의 수명이 다한 뒤.
    await h.redis.del(fresh);
    const refused = await registerKey(s);
    expect([refused.res.statusCode, refused.res.json().error.code]).toEqual([403, 'reauth_required']);
    expect(await itemsOf(s.user.id)).toHaveLength(1);

    await h.redis.set(fresh, '1', 'EX', 300);
    const next = await registerKey(s);
    expect(next.res.json()).toEqual({ keyId: next.d.keyId });
    expect(await itemsOf(s.user.id)).toHaveLength(0);
    expect(await loginStates.domains(s.user.id)).toEqual([]);
  });
});

describe('로그인 항목', () => {
  it('저장·덮어쓰기·바꾸기·삭제, 삭제하면 그 도메인의 로그인 상태도 지운다', async () => {
    const owner = await userWithKey();
    const { s } = owner;
    const { id } = (await call(s, 'POST', '/v1/vault/items', loginBody(owner))).json() as { id: string };
    // 같은 사이트·아이디는 덮어쓴다.
    expect((await call(s, 'POST', '/v1/vault/items', loginBody(owner, { totp: true }))).json()).toEqual({ id });
    expect((await call(s, 'GET', '/v1/vault')).json().items).toEqual([expect.objectContaining({ id, site: 'shop.example', hasTotp: true })]);

    expect((await call(s, 'PUT', `/v1/vault/items/${id}`, loginBody(owner, { username: 'other@example.com' }))).statusCode).toBe(200);
    expect((await itemsOf(s.user.id))[0]).toMatchObject({ username: 'other@example.com', totpRecord: null });

    await loginStates.save({ userId: s.user.id, keyId: owner.keyId, domain: 'shop.example', state: emptyState });
    expect((await call(s, 'DELETE', `/v1/vault/items/${id}`)).statusCode).toBe(200);
    expect(await loginStates.domains(s.user.id)).toEqual([]);
    expect(await itemsOf(s.user.id)).toHaveLength(0);
    // 도는 작업이 옛 계정의 상태를 다시 남기지 않게 표시한다(바꾸기 1, 삭제 1).
    expect(await h.redis.hgetall(`vault:login-revoked:${s.user.id}`)).toEqual({ 'shop.example': '2' });
  });

  it('남의 항목은 없는 것이고, 남의 user_id·다른 key_id·틀린 서명·평문 필드·저장할 수 없는 사이트는 거절한다', async () => {
    const owner = await userWithKey();
    const other = await userWithKey();
    const { id } = (await call(owner.s, 'POST', '/v1/vault/items', loginBody(owner))).json() as { id: string };
    expect((await call(other.s, 'DELETE', `/v1/vault/items/${id}`)).json().error.code).toBe('item_not_found');
    expect((await call(other.s, 'PUT', `/v1/vault/items/${id}`, loginBody(other))).json().error.code).toBe('item_not_found');

    const save = async (body: object) => (await call(owner.s, 'POST', '/v1/vault/items', body)).json().error?.code;
    const good = loginBody(owner);
    expect(await save({ ...good, record: { ...good.record, user_id: other.s.user.id } })).toBe('invalid_request');
    expect(await save({ ...good, record: { ...good.record, key_id: other.keyId } })).toBe('key_mismatch');
    expect(await save({ ...good, site: 'evil.example' })).toBe('bad_bind');
    expect(await save({ ...good, password: 'fake-plain-password-not-real' })).toBe('invalid_request');
    expect(await save({ ...good, record: { ...good.record, value: 'fake-plain-password-not-real' } })).toBe('invalid_request');
    expect(await save({ ...good, kind: 'card' })).toBe('invalid_request');
    expect(await save({ ...good, kind: 'note' })).toBe('invalid_request');
    for (const site of ['www.shop.example', 'co.kr', '192.0.2.1', 'Shop.example', 'shop.example/login']) expect(await save(loginBody(owner, { site }))).toBe('invalid_request');
  });

  it('키가 없으면 key_required, 저장은 분당 30건', async () => {
    const s = await newSession(h);
    expect((await call(s, 'POST', '/v1/vault/items', {})).json().error.code).toBe('key_required');
    for (let i = 1; i < 30; i++) await call(s, 'POST', '/v1/vault/items', {});
    const over = await call(s, 'POST', '/v1/vault/items', {});
    expect([over.statusCode, over.json().error.code]).toEqual([429, 'rate_limited']);
  });
});

describe('노드 명령 중계', () => {
  const envelope = { v: 4, node: 'fake-node', enc: 'fake-enc', ct: 'fake-ct' };
  const commands = (s: Session, e: object) => call(s, 'POST', '/v1/vault/nodes/fake-node/commands', { envelope: e });
  const replyWith = (body: object) => ({ reply: { body: Buffer.from(JSON.stringify(body)).toString('base64url'), sig: 'fake-sig' } });
  const untilOf = async (s: Session) => (await h.t.db.select().from(vaultKeys).where(eq(vaultKeys.userId, s.user.id)))[0]!.accessUntil;

  it('세션의 user_id 로 전달하고 답의 만료 시각을 적으며, off 면 로그인 상태를 지운다', async () => {
    const { s, keyId } = await userWithKey();
    const command = vi.spyOn(secrets, 'command');
    const deadline = h.clock.now + 86_400_000;
    command.mockResolvedValueOnce(replyWith({ command: 'renew', ok: true, key_id: keyId, deadline_ms: deadline }));
    expect((await commands(s, envelope)).statusCode).toBe(200);
    expect(command).toHaveBeenLastCalledWith('fake-node', { userId: s.user.id, envelope });
    expect((await untilOf(s))!.getTime()).toBe(deadline);

    // 다른 키의 답은 적지 않는다.
    command.mockResolvedValueOnce(replyWith({ command: 'off', ok: true, key_id: 'ffffffffffffffff', deadline_ms: 0 }));
    await commands(s, envelope);
    expect((await untilOf(s))!.getTime()).toBe(deadline);

    await loginStates.save({ userId: s.user.id, keyId, domain: 'shop.example', state: emptyState });
    command.mockResolvedValueOnce(replyWith({ command: 'off', ok: true, key_id: keyId, deadline_ms: 0 }));
    await commands(s, envelope);
    expect((await untilOf(s))!.getTime()).toBe(h.clock.now);
    expect(await loginStates.domains(s.user.id)).toEqual([]);
    expect(await h.redis.hgetall(`vault:login-revoked:${s.user.id}`)).toEqual({ '*': '1' });
    command.mockRestore();
  });

  it('노드의 거절은 그 code 로, 다른 노드의 봉투·남는 필드는 거절, challenge 를 전달한다', async () => {
    const { s } = await userWithKey();
    secrets.failNext('command', 'bad_challenge');
    const refused = await commands(s, envelope);
    expect([refused.statusCode, refused.json().error.code]).toEqual([400, 'bad_challenge']);
    expect((await commands(s, { ...envelope, node: 'x' })).json().error.code).toBe('invalid_request');
    expect((await commands(s, { ...envelope, value: 'fake' })).json().error.code).toBe('invalid_request');
    expect((await call(s, 'POST', '/v1/vault/nodes/fake-node/challenge', {})).json()).toEqual({ challenge: 'fake-challenge' });
  });
});

describe('입력 카드 답', () => {
  it('로그인 저장: 항목·답·카드를 함께 확정하고 job 을 깨우며, 재전송은 같은 결과', async () => {
    const owner = await userWithKey();
    const w = await waiting(owner.s.user.id, 'login', 'www.shop.example');
    const body = loginBody(owner);
    const first = (await complete(owner.s, w.requestId, body)).json() as { itemId: string };
    expect(first).toEqual({ saved: true, request: 'answered', itemId: first.itemId });
    expect(await stateOf(w.cardId)).toMatchObject({ status: 'done', doneText: '금고에 저장했어요' });
    expect(await stateOf(w.taskCardId)).toMatchObject({ currentLabel: '답을 받았어요' });
    expect(await requestOf(w.requestId)).toMatchObject({ status: 'answered', answeredBy: 'app', vault: { result: 'saved', itemId: first.itemId } });
    expect((await complete(owner.s, w.requestId, body)).json()).toEqual(first);
    expect(resumesOf(w.requestId)).toHaveLength(1);
  });

  it('채팅 말이 먼저 닫은 카드는 항목만 저장하고 closed 로 답한다', async () => {
    const owner = await userWithKey();
    const userId = owner.s.user.id;
    const w = await waiting(userId, 'login');
    await h.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId, requestId: w.requestId, taskId: w.taskId, optionId: null, answerText: '다른 걸로 해 줘', answeredBy: 'chat', superseded: true, at: new Date() }, async () => null));
    expect(await stateOf(w.cardId)).toMatchObject({ status: 'closed', doneText: '취소됨' });
    expect((await complete(owner.s, w.requestId, loginBody(owner))).json()).toMatchObject({ saved: true, request: 'closed' });
    expect(await itemsOf(userId)).toHaveLength(1);
    expect(await requestOf(w.requestId)).toMatchObject({ answeredBy: 'chat', vault: { result: null } });
    expect(resumesOf(w.requestId)).toHaveLength(0);
  });

  it('접근·닫기·「비밀번호를 모르겠어요」, 닫힌 접근 카드의 답은 아무것도 하지 않는다', async () => {
    const owner = await userWithKey();
    const access = await waiting(owner.s.user.id, 'access');
    expect((await complete(owner.s, access.requestId, {})).json()).toEqual({ saved: true, request: 'answered' });
    expect(await stateOf(access.cardId)).toMatchObject({ status: 'done', doneText: '켰어요' });

    const closed = await waiting(owner.s.user.id, 'access');
    expect((await dismiss(owner.s, closed.requestId, 'forgot')).json().error.code).toBe('invalid_request');
    expect((await dismiss(owner.s, closed.requestId, 'closed')).json()).toEqual({ request: 'answered' });
    expect(await stateOf(closed.cardId)).toMatchObject({ status: 'closed' });
    expect((await complete(owner.s, closed.requestId, {})).json()).toEqual({ saved: true, request: 'closed' });
    expect(await requestOf(closed.requestId)).toMatchObject({ vault: { result: 'dismissed' } });

    const forgot = await waiting(owner.s.user.id, 'login');
    expect((await dismiss(owner.s, forgot.requestId, 'forgot')).statusCode).toBe(200);
    expect(await requestOf(forgot.requestId)).toMatchObject({ vault: { result: 'forgot' } });

    const noId = await waiting(owner.s.user.id, 'login');
    expect((await call(owner.s, 'POST', `/v1/vault/requests/${noId.requestId}/dismiss`, { reason: 'forgot', what: 'username' })).statusCode).toBe(200);
    expect(await requestOf(noId.requestId)).toMatchObject({ vault: { result: 'forgot', what: 'username' } });
    expect(await stateOf(noId.cardId)).toMatchObject({ doneText: '아이디를 모른다고 했어요' });
  });

  it('남의 요청은 없는 것이고, 카드의 사이트가 아닌 저장은 거절한다', async () => {
    const owner = await userWithKey();
    const other = await userWithKey();
    const w = await waiting(owner.s.user.id, 'login');
    expect((await complete(other.s, w.requestId, loginBody(other))).json().error.code).toBe('request_not_found');
    expect((await dismiss(other.s, w.requestId, 'closed')).json().error.code).toBe('request_not_found');
    expect((await complete(owner.s, w.requestId, loginBody(owner, { site: 'other.example' }))).json().error.code).toBe('invalid_request');
    expect((await requestOf(w.requestId)).status).toBe('open');
  });

  it('입력 요청에 허락 버튼 답을 보내면 거절한다', async () => {
    const owner = await userWithKey();
    const w = await waiting(owner.s.user.id, 'login');
    const c = await TestWs.connect(`${base}/v1/ws?after=0`, owner.s.accessToken);
    await c.waitForFrame('hello');
    c.send('permission.answer', { requestId: w.requestId, optionId: 'stop' });
    expect((await c.waitForFrame('error')).payload).toEqual({ code: 'permission_not_found', requestId: w.requestId });
    expect((await requestOf(w.requestId)).status).toBe('open');
    c.ws.terminate();
  });
});

function cardBody({ s, keyId }: Owner, id = `fake-card-${randomUUID()}`) {
  return { kind: 'card' as const, record: fakeRecord({ id, userId: s.user.id, keyId, kind: 'vault_card' }), card: { last4: '0000', exp: '01/99', holder: 'FAKE HOLDER' } };
}
function secretBody({ s, d, keyId }: Owner, sites = ['shop.example'], allowPlain = false) {
  const record = fakeRecord({ id: `fake-secret-${randomUUID()}`, userId: s.user.id, keyId });
  const bind = sign(d, itemBindBytes({ userId: s.user.id, recordIds: [record.id], sites, allowPlain }));
  return { kind: 'secret' as const, record, label: '가짜 비밀 값', sites, allowPlain, bind };
}
const chain = ['shop.example', 'pay.example'];
const cardSiteBind = (owner: Owner, recordId: string, hosts = chain) => sign(owner.d, cardSiteBindBytes({ userId: owner.s.user.id, recordId, chain: hosts }));
const sitesOf = (itemId: string) => h.t.db.select().from(vaultCardSites).where(eq(vaultCardSites.itemId, itemId));

async function savedCard(owner: Owner) {
  const body = cardBody(owner);
  const { id } = (await call(owner.s, 'POST', '/v1/vault/items', body)).json() as { id: string };
  return { itemId: id, recordId: body.record.id, body };
}
async function confirming(owner: Owner, card: { itemId: string; recordId: string }) {
  return waiting(owner.s.user.id, 'card_site', 'pay.example', { itemId: card.itemId, recordId: card.recordId, chain, purchase: null });
}

describe('카드·비밀 정보 항목', () => {
  it('개인 정보는 사이트 없이 저장하고 지운다', async () => {
    const owner = await userWithKey();
    const { record, bind } = secretBody(owner, []);
    const body = { kind: 'info', record, bind, label: '집 주소' };
    expect((await call(owner.s, 'POST', '/v1/vault/items', { ...body, sites: ['shop.example'] })).json().error.code).toBe('invalid_request');
    const { id } = (await call(owner.s, 'POST', '/v1/vault/items', body)).json() as { id: string };
    expect((await call(owner.s, 'GET', '/v1/vault')).json().items).toMatchObject([{ id, kind: 'info', label: '집 주소', sites: [] }]);
    expect((await call(owner.s, 'DELETE', `/v1/vault/items/${id}`)).statusCode).toBe(200);
    expect((await call(owner.s, 'GET', '/v1/vault')).json().items).toEqual([]);
  });

  it('다른 사이트에 넣는 확인은 로그인의 서명으로만 남는다. 카드 확인의 서명은 받지 않는다', async () => {
    const owner = await userWithKey();
    // 항목의 종류는 서명에 영향이 없다: 확인은 기록 id 와 호스트에 묶인다.
    const item = await savedCard(owner);
    const hosts = ['www.amazon.de'];
    const w = await waiting(owner.s.user.id, 'item_site', hosts[0]!, { itemId: item.itemId, recordId: item.recordId, chain: hosts });
    expect((await complete(owner.s, w.requestId, { bind: cardSiteBind(owner, item.recordId, hosts) })).json().error.code).toBe('bad_bind');
    const bind = sign(owner.d, itemSiteBindBytes({ userId: owner.s.user.id, recordId: item.recordId, chain: hosts }));
    expect((await complete(owner.s, w.requestId, { bind })).json()).toEqual({ saved: true, request: 'answered' });
    expect(await sitesOf(item.itemId)).toMatchObject([{ chain: hosts, bind }]);
  });

  it('카드 우편번호는 선택 칸이다: 없으면 싣지 않고, 틀린 꼴은 거절한다', async () => {
    const owner = await userWithKey();
    const body = cardBody(owner);
    const card = { ...body.card, zip: '100-0001' };
    const { id } = (await call(owner.s, 'POST', '/v1/vault/items', { ...body, card })).json() as { id: string };
    const listed = async () => (await call(owner.s, 'GET', '/v1/vault')).json().items[0].card;
    expect(await listed()).toEqual(card);
    for (const zip of ['우편', 'a'.repeat(17), ' 123', 12345]) {
      expect((await call(owner.s, 'PUT', `/v1/vault/items/${id}`, { ...body, card: { ...body.card, zip } })).statusCode).toBe(400);
    }
    // 우편번호 없이 다시 저장한 카드(지난 앱)는 빈 값이다.
    expect((await call(owner.s, 'PUT', `/v1/vault/items/${id}`, body)).statusCode).toBe(200);
    expect(await listed()).toEqual(body.card);
  });

  it('저장·바꾸기·삭제. 같은 기록의 재전송은 한 항목이고, 기록을 바꾸면 확인한 곳이 지워진다', async () => {
    const owner = await userWithKey();
    const card = await savedCard(owner);
    expect((await call(owner.s, 'POST', '/v1/vault/items', card.body)).json()).toEqual({ id: card.itemId });
    const secret = secretBody(owner, ['shop.example', 'other.example'], true);
    const { id: secretId } = (await call(owner.s, 'POST', '/v1/vault/items', secret)).json() as { id: string };
    expect((await call(owner.s, 'GET', '/v1/vault')).json().items).toEqual([
      expect.objectContaining({ id: card.itemId, kind: 'card', card: card.body.card }),
      expect.objectContaining({ id: secretId, kind: 'secret', sites: ['shop.example', 'other.example'], allowPlain: true }),
    ]);

    const confirm = () => h.t.db.insert(vaultCardSites).values({ itemId: card.itemId, chain, bind: 'fake-bind' });
    await confirm();
    // 기록이 그대로면 확인한 곳은 남는다.
    await call(owner.s, 'PUT', `/v1/vault/items/${card.itemId}`, { ...card.body, card: { ...card.body.card, holder: 'OTHER FAKE' } });
    expect(await sitesOf(card.itemId)).toHaveLength(1);
    expect((await call(owner.s, 'PUT', `/v1/vault/items/${card.itemId}`, cardBody(owner))).statusCode).toBe(200);
    expect(await sitesOf(card.itemId)).toHaveLength(0);

    await confirm();
    expect((await call(owner.s, 'DELETE', `/v1/vault/items/${card.itemId}`)).statusCode).toBe(200);
    expect(await sitesOf(card.itemId)).toHaveLength(0);
    expect((await call(owner.s, 'PUT', `/v1/vault/items/${secretId}`, card.body)).json().error.code).toBe('invalid_request');
    expect((await call(owner.s, 'DELETE', `/v1/vault/items/${secretId}`)).statusCode).toBe(200);
  });

  it('같은 기록이 한꺼번에 두 번 와도 한 항목이다', async () => {
    const owner = await userWithKey();
    const secret = secretBody(owner);
    // 연결을 먼저 열어 두어야 저장이 겹친다.
    await Promise.all([1, 2, 3, 4].map(() => call(owner.s, 'GET', '/v1/vault')));
    const both = await Promise.all([1, 2, 3, 4].map(() => call(owner.s, 'POST', '/v1/vault/items', secret)));
    expect(new Set(both.map((r) => r.json().id)).size).toBe(1);
    expect((await call(owner.s, 'GET', '/v1/vault')).json().items).toHaveLength(1);
  });

  it('카드 번호·CVC·값을 실을 자리가 없고, 서명 없는 비밀 정보는 거절한다', async () => {
    const owner = await userWithKey();
    const save = async (body: object) => (await call(owner.s, 'POST', '/v1/vault/items', body)).json().error?.code;
    const card = cardBody(owner);
    expect(await save({ ...card, number: 'fake-number' })).toBe('invalid_request');
    expect(await save({ ...card, card: { ...card.card, cvc: 'fake' } })).toBe('invalid_request');
    expect(await save({ ...card, card: { ...card.card, last4: 'fake-number' } })).toBe('invalid_request');
    const secret = secretBody(owner);
    expect(await save({ ...secret, value: 'fake-secret-not-real' })).toBe('invalid_request');
    // 빈 목록은 스위치를 끈 것이다: 그 목록에 한 서명이 있어야 한다.
    expect(await save({ ...secret, sites: [] })).toBe('bad_bind');
    expect(await save({ ...secret, bind: undefined })).toBe('bad_bind');
    expect(await save({ ...secret, allowPlain: true })).toBe('bad_bind');
  });

  it('새 키를 만들면 항목·확인한 곳·맡긴 값의 표시가 모두 지워진다', async () => {
    const owner = await userWithKey();
    const card = await savedCard(owner);
    await h.t.db.insert(vaultCardSites).values({ itemId: card.itemId, chain, bind: 'fake-bind' });
    const w = await waiting(owner.s.user.id, 'code', 'shop.example');
    await complete(owner.s, w.requestId, { oneTimeId: `fake-once-${randomUUID()}` });
    expect((await registerKey(owner.s)).res.statusCode).toBe(200);
    expect(await itemsOf(owner.s.user.id)).toHaveLength(0);
    expect(await sitesOf(card.itemId)).toHaveLength(0);
    expect(await h.t.db.select().from(vaultOneTime).where(eq(vaultOneTime.userId, owner.s.user.id))).toHaveLength(0);
  });
});

describe('카드·비밀 정보·맡기기 카드의 답', () => {
  it('채팅에 적은 인증번호는 가린 글만 남는다(명세 21 §16.9)', async () => {
    const owner = await userWithKey();
    const userId = owner.s.user.id;
    await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    const saidOf = async () => (await h.t.db.select({ role: messages.role, body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(messages.seq)).filter((m) => m.body && 'text' in (m.body as object)).map((m) => [m.role, (m.body as { text: string }).text]);
    const w = await waiting(userId, 'code', 'shop.example');

    // 값을 맡기지 못한 앱이 글로 보낸 것: 가려서 남기고 카드로 돌려보낸다.
    expect((await call(owner.s, 'POST', '/v1/messages', { text: '인증번호 482913이야', clientId: randomUUID() })).statusCode).toBe(200);
    expect(await saidOf()).toEqual([['user', '인증번호 ••••이야'], ['pickle', '인증번호는 입력 카드에 넣어 주세요. 채팅에 적은 번호는 저장하지 않았어요.']]);
    expect((await requestOf(w.requestId)).status).toBe('open');

    // 앱이 암호화해 맡긴 것: 대화에는 가린 말만 남는다.
    expect((await complete(owner.s, w.requestId, { oneTimeId: `fake-once-${randomUUID()}`, chat: true })).json()).toEqual({ saved: true, request: 'answered' });
    expect((await saidOf()).at(-1)).toEqual(['user', '••••']);

    // 카드가 막 닫힌 뒤에 번호만 적어도 남기지 않는다.
    expect((await call(owner.s, 'POST', '/v1/messages', { text: '771122', clientId: randomUUID() })).statusCode).toBe(200);
    expect((await saidOf()).at(-1)).toEqual(['user', '••••']);
  });

  it('만료로 닫힌 인증번호 카드의 답은 아무것도 남기지 않는다', async () => {
    const owner = await userWithKey();
    const w = await waiting(owner.s.user.id, 'code', 'shop.example');
    await h.t.db.update(permissionRequests).set({ status: 'answered', answeredBy: 'app', answeredAt: new Date(), vault: sql`${permissionRequests.vault} || '{"result":"expired"}'::jsonb` }).where(eq(permissionRequests.id, w.requestId));
    expect((await complete(owner.s, w.requestId, { oneTimeId: `fake-once-${randomUUID()}` })).json()).toEqual({ saved: true, request: 'closed' });
    expect((await dismiss(owner.s, w.requestId, 'closed')).json()).toEqual({ request: 'closed' });
    expect(await h.t.db.select().from(vaultOneTime).where(eq(vaultOneTime.userId, owner.s.user.id))).toHaveLength(0);
  });

  it('카드와 비밀 정보를 저장하고, 양식·호스트가 다른 답은 거절한다', async () => {
    const owner = await userWithKey();
    const userId = owner.s.user.id;
    const c = await waiting(userId, 'card');
    expect((await complete(owner.s, c.requestId, secretBody(owner))).json().error.code).toBe('invalid_request');
    const card = cardBody(owner);
    const first = (await complete(owner.s, c.requestId, card)).json();
    expect(first).toMatchObject({ saved: true, request: 'answered' });
    expect(await stateOf(c.cardId)).toMatchObject({ status: 'done', doneText: '카드를 저장했어요' });
    expect((await complete(owner.s, c.requestId, card)).json()).toEqual(first);

    const x = await waiting(userId, 'secret', 'www.shop.example', { label: '가짜 비밀 값' });
    // 카드의 사이트를 빼고 다른 사이트만 남겨도 저장한다.
    expect((await complete(owner.s, x.requestId, secretBody(owner, ['other.example']))).json()).toMatchObject({ request: 'answered' });
    expect(await stateOf(x.cardId)).toMatchObject({ status: 'done', doneText: '금고에 저장했어요' });
  });

  it('사이트 없이 맡긴 비밀 값은 작업에 묶지 않고, 그 값을 넣을 곳의 확인을 그 행에 남긴다. 인증번호는 사이트가 있어야 한다', async () => {
    const owner = await userWithKey();
    const userId = owner.s.user.id;
    const code = await waiting(userId, 'code');
    expect((await complete(owner.s, code.requestId, { oneTimeId: `ONCE_${randomUUID()}` })).json().error.code).toBe('invalid_request');
    const once = await waiting(userId, 'secret', null, { label: '가짜 한 번 값', once: true });
    const oneTimeId = `ONCE_${randomUUID()}`;
    expect((await complete(owner.s, once.requestId, { oneTimeId })).json()).toEqual({ saved: true, request: 'answered' });
    const held = () => h.t.db.select().from(vaultOneTime).where(eq(vaultOneTime.userId, userId));
    expect(await held()).toEqual([expect.objectContaining({ id: oneTimeId, taskId: null, site: null, confirmed: [] })]);

    const hosts = ['pay.example'];
    const w = await waiting(userId, 'item_site', hosts[0]!, { itemId: oneTimeId, recordId: oneTimeId, chain: hosts });
    const bind = sign(owner.d, itemSiteBindBytes({ userId, recordId: oneTimeId, chain: hosts }));
    expect((await complete(owner.s, w.requestId, { bind })).json()).toEqual({ saved: true, request: 'answered' });
    expect((await held())[0]!.confirmed).toEqual([{ chain: hosts, bind }]);
  });

  it('맡기기·인증번호는 표시만 남기고 100개까지다. 닫힌 카드는 아무것도 남기지 않는다', async () => {
    const owner = await userWithKey();
    const userId = owner.s.user.id;
    const onceOf = () => h.t.db.select().from(vaultOneTime).where(eq(vaultOneTime.userId, userId));
    const once = await waiting(userId, 'secret', 'www.shop.example', { label: '가짜 비밀 값', once: true });
    expect((await complete(owner.s, once.requestId, secretBody(owner))).json().error.code).toBe('invalid_request');
    const oneTimeId = `fake-once-${randomUUID()}`;
    expect((await complete(owner.s, once.requestId, { oneTimeId })).json()).toEqual({ saved: true, request: 'answered' });
    expect((await complete(owner.s, once.requestId, { oneTimeId })).json()).toEqual({ saved: true, request: 'answered' });
    expect(await onceOf()).toEqual([expect.objectContaining({ id: oneTimeId, taskId: once.taskId, keyId: owner.keyId, label: '가짜 비밀 값', site: 'shop.example', expiresAt: new Date(h.clock.now + 86_400_000) })]);
    expect(await stateOf(once.cardId)).toMatchObject({ status: 'done', doneText: '맡겼어요' });
    expect(await requestOf(once.requestId)).toMatchObject({ vault: { result: 'ready', itemId: oneTimeId } });

    const sent = await waiting(userId, 'code', 'shop.example');
    await complete(owner.s, sent.requestId, { oneTimeId: `fake-once-${randomUUID()}` });
    // 받았을 뿐 확인한 것이 아니다: 틀린 번호도 이 카드를 지난다(#298).
    expect(await stateOf(sent.cardId)).toMatchObject({ status: 'done', doneText: '보냈어요' });

    // 이미 둘을 맡겼다. 상한(100)까지 채운다.
    await h.t.db.insert(vaultOneTime).values(Array.from({ length: 98 }, () => ({ id: `fake-once-${randomUUID()}`, userId, taskId: once.taskId, keyId: owner.keyId, label: 'x', site: 'shop.example', expiresAt: new Date(h.clock.now + 1000) })));
    const code = await waiting(userId, 'code', 'shop.example');
    const over = await complete(owner.s, code.requestId, { oneTimeId: `fake-once-${randomUUID()}` });
    expect([over.statusCode, over.json().error.code]).toEqual([429, 'account_limit']);
    expect((await requestOf(code.requestId)).status).toBe('open');

    await dismiss(owner.s, code.requestId, 'closed');
    expect((await complete(owner.s, code.requestId, { oneTimeId: `fake-once-${randomUUID()}` })).json()).toEqual({ saved: true, request: 'closed' });
    expect(await onceOf()).toHaveLength(100);
  });
});

describe('카드 넣는 곳 확인', () => {
  it('요청에 적힌 카드 기록·체인의 서명만 받아 답과 확인한 곳을 함께 적는다', async () => {
    const owner = await userWithKey();
    const other = await userWithKey();
    const card = await savedCard(owner);
    const w = await confirming(owner, card);
    const code = async (s: Session, body: object) => (await complete(s, w.requestId, body)).json().error.code;
    expect(await code(owner.s, {})).toBe('invalid_request');
    expect(await code(owner.s, { bind: cardSiteBind(owner, card.recordId, ['evil.example']) })).toBe('bad_bind');
    expect(await code(owner.s, { bind: cardSiteBind(owner, 'fake-card-other') })).toBe('bad_bind');
    expect(await code(owner.s, { bind: cardSiteBind(other, card.recordId) })).toBe('bad_bind');
    expect(await code(other.s, { bind: cardSiteBind(owner, card.recordId) })).toBe('request_not_found');
    expect(await sitesOf(card.itemId)).toHaveLength(0);

    const bind = cardSiteBind(owner, card.recordId);
    expect((await complete(owner.s, w.requestId, { bind })).json()).toEqual({ saved: true, request: 'answered' });
    expect((await complete(owner.s, w.requestId, { bind })).json()).toEqual({ saved: true, request: 'answered' });
    expect(await sitesOf(card.itemId)).toEqual([expect.objectContaining({ chain, bind })]);
    expect(await stateOf(w.cardId)).toMatchObject({ status: 'done', doneText: '이곳에 넣기로 했어요' });
    expect(await requestOf(w.requestId)).toMatchObject({ vault: { result: 'confirmed' } });
    expect(resumesOf(w.requestId)).toHaveLength(1);
  });

  it('넣지 않기·닫힌 카드·그 사이에 바뀐 카드는 저장하지 않는다', async () => {
    const owner = await userWithKey();
    const card = await savedCard(owner);
    const bind = cardSiteBind(owner, card.recordId);

    const no = await confirming(owner, card);
    await dismiss(owner.s, no.requestId, 'closed');
    expect(await stateOf(no.cardId)).toMatchObject({ status: 'closed', doneText: '취소됨' });
    expect((await complete(owner.s, no.requestId, { bind })).json()).toEqual({ saved: true, request: 'closed' });

    const changed = await confirming(owner, card);
    await call(owner.s, 'PUT', `/v1/vault/items/${card.itemId}`, cardBody(owner));
    expect((await complete(owner.s, changed.requestId, { bind })).json()).toEqual({ saved: true, request: 'closed' });
    expect(await requestOf(changed.requestId)).toMatchObject({ vault: { result: 'expired' } });
    expect(await sitesOf(card.itemId)).toHaveLength(0);
  });
});

describe('접근 기록', () => {
  const listRequest = (signPk: Buffer, type = 'list_request') => ({ body: Buffer.from(JSON.stringify({ v: 4, type, sign_pk: signPk.toString('base64url'), family: 's' })).toString('base64url'), sig: 'fake-sig' });
  const list = (s: Session, request: object) => call(s, 'POST', '/v1/vault/log/list', { request });
  const records = (s: Session, body: object) => call(s, 'POST', '/v1/vault/log/records', body);

  it('계정의 sign_pk 로 낸 목록 요청만 노드에 전달한다', async () => {
    const owner = await userWithKey();
    const other = await userWithKey();
    expect((await list(owner.s, listRequest(owner.d.signPk))).json().statement).toBeDefined();
    const refused = await list(owner.s, listRequest(other.d.signPk));
    expect([refused.statusCode, refused.json().error.code]).toEqual([403, 'not_allowed']);
    expect((await list(owner.s, listRequest(owner.d.signPk, 'renew'))).statusCode).toBe(403);
    expect((await list(owner.s, { ...listRequest(owner.d.signPk), extra: 1 })).json().error.code).toBe('invalid_request');
  });

  it('본문은 내 key_id 아래에서만 읽고, 이름 형식과 100건 제한을 지킨다', async () => {
    const owner = await userWithKey();
    const other = await userWithKey();
    logs.put(owner.keyId, 's', 'fake-name_1', Buffer.from('fake-body'));
    const ask = { family: 's', names: ['fake-name_1', 'fake-missing'] };
    expect((await records(owner.s, ask)).json()).toEqual({ records: [{ name: 'fake-name_1', body: Buffer.from('fake-body').toString('base64url') }, { name: 'fake-missing', body: null }] });
    expect((await records(other.s, ask)).json().records.map((r: { body: string | null }) => r.body)).toEqual([null, null]);
    for (const bad of [{ family: 'x', names: [] }, { family: 's', names: ['a/b'] }, { family: 's', names: ['..'] }, { family: 's', names: Array(101).fill('n') }, { ...ask, keyId: other.keyId }]) {
      expect((await records(owner.s, bad)).json().error.code).toBe('invalid_request');
    }
  });

  it('분당 60건을 넘으면 429', async () => {
    const owner = await userWithKey();
    for (let i = 0; i < 60; i++) await records(owner.s, { family: 's', names: [] });
    expect((await records(owner.s, { family: 's', names: [] })).statusCode).toBe(429);
  });
});
