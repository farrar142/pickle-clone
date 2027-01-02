// 네이버 메일 연결(명세 06 §4·§7): 서명을 확인한 뒤에만 열고, 읽기 전용으로만 본다. IMAP 은 가짜 서버, 비밀 보관은 가짜.
import { generateKeyPairSync, sign } from 'node:crypto';
import { desc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectFlows, connections, events, memories, syncJobs, vaultKeys } from '@pickle/db';
import { loadConnectSettings, NAVER_FLOW } from '@pickle/protocol';
import { itemBindBytes } from '@pickle/vault';
import { fakeRecord, FakeConnectedVault, FakeSecretVault } from '@pickle/vault/testing';
import { DEV_IMAP_ACCOUNT, startDevImap, type DevImap } from '../../../api/src/dev/devImap.js';
import { imapLogin, openNaverMail, openNodeNaver } from '@pickle/core/connect/imap.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import { watchSecret } from '../../src/automation/secrets.js';
import { openMailSink, openMailSource } from '../../src/connect/sources.js';
import { runSync } from '../../src/connect/sync.js';
import { greetMail } from '../../src/proactive/greet.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { scriptedRouter, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let imap: DevImap;
let deps: FeatureDeps;
const vault = new FakeSecretVault();
const notices: unknown[] = [];

beforeAll(async () => {
  e = await createEnv();
  imap = await startDevImap({ host: '127.0.0.1', port: 0, httpPort: 0 });
  const connect = loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', DEV_IMAP_ALLOW: '1', NAVER_IMAP_HOST: '127.0.0.1', NAVER_IMAP_PORT: String(imap.port) });
  deps = {
    db: e.t.db, redis: e.redis, now: () => new Date(), router: undefined as never, connect, queues: e.queues, vault,
    push: { sendNotice: async (_u: string, n: unknown) => void notices.push(n) } as never,
  };
});
afterAll(async () => {
  imap.close();
  await e.close();
});

/** 앱처럼 비밀번호를 기록으로 맡기고 서명해, api 가 둔 모양의 흐름 행을 만든다. */
async function submitted(o: { password?: string; email?: string; forged?: boolean; userId?: string } = {}) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const signPk = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
  const userId = o.userId ?? (await newSettingUser(e));
  const keyId = `fake-${userId}`;
  await e.t.db.insert(vaultKeys).values({ userId, keyId, signPk, logPk: 'x' }).onConflictDoUpdate({ target: vaultKeys.userId, set: { signPk } });
  const record = fakeRecord({ id: `naver-${Math.random()}`, userId, keyId });
  vault.put(userId, record.id, 'value', o.password ?? DEV_IMAP_ACCOUNT.password);
  const sites = [o.forged ? 'example.com' : 'naver.com'];
  const bind = sign(null, itemBindBytes({ userId, recordIds: [record.id], sites, allowPlain: false }), privateKey).toString('base64url');
  const state = `naver-${Math.random()}`;
  const payload = { email: o.email ?? DEV_IMAP_ACCOUNT.email, record, bind };
  await e.t.db.insert(connectFlows).values({ state, userId, sessionId: crypto.randomUUID(), codeVerifier: '', appChallenge: NAVER_FLOW, code: JSON.stringify(payload), expiresAt: new Date(Date.now() + 600_000) });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: state });
  return userId;
}

const rows = (userId: string) => e.t.db.select().from(connections).where(eq(connections.userId, userId));
const failure = async (userId: string) => (await e.t.db.select().from(events).where(eq(events.userId, userId)).orderBy(desc(events.seq))).find((v) => v.type === 'connection.failed')?.payload;

describe('네이버 연결', () => {
  it('로그인해 본 뒤 연결을 만들고 첫 읽기를 줄 세운다. 같은 주소는 남이 못 붙인다', async () => {
    const userId = await submitted();
    const [row] = await rows(userId);
    expect(row).toMatchObject({ provider: 'naver', accountEmail: DEV_IMAP_ACCOUNT.email, mailOn: true, calendarOn: false, status: 'connected', granted: { mail: true, calendar: false } });
    expect(await e.t.db.select().from(syncJobs).where(eq(syncJobs.connectionId, row!.id))).toMatchObject([{ kind: 'first', status: 'queued' }]);
    expect(await failure(await submitted())).toEqual({ provider: 'naver', reason: 'in_use' });

    // 비밀번호를 네이버에서 지우면 「다시 연결 필요」가 되고 카드·알림이 한 번 나간다.
    imap.reject(true);
    notices.length = 0;
    await expect(openNaverMail(deps, { userId, connectionId: row!.id, context: '시험' })).rejects.toMatchObject({ reason: 'reconnect' });
    await expect(openNaverMail(deps, { userId, connectionId: row!.id, context: '시험' })).rejects.toMatchObject({ reason: 'reconnect' });
    imap.reject(false);
    expect((await rows(userId))[0]).toMatchObject({ status: 'reconnect', keyRecord: null });
    expect(notices).toHaveLength(1);
  });

  it('틀린 비밀번호와 꺼진 접근은 연결하지 않고 알린다', async () => {
    const wrong = await submitted({ password: 'wrong', email: 'other@naver.com' });
    expect(await rows(wrong)).toEqual([]);
    expect(await failure(wrong)).toEqual({ provider: 'naver', reason: 'auth' });
    vault.failNext('release', 'delegation_absent');
    expect(await failure(await submitted())).toEqual({ provider: 'naver', reason: 'access_off' });
  });

  it('bind 가 맞지 않으면 기록을 열지 않는다', async () => {
    const released = () => vault.calls.filter((c) => c.method === 'release').length;
    const before = released();
    const userId = await submitted({ forged: true });
    expect(released()).toBe(before);
    expect(await rows(userId)).toEqual([]);
  });
});

describe('네이버 MailSource', () => {
  it('받은·보낸 메일함을 합쳐 찾고, 새 메일 위치를 준다', async () => {
    await e.t.db.delete(connections);
    const userId = await submitted();
    const [row] = await rows(userId);
    const source = await openMailSource(deps, { userId, connectionId: row!.id, context: '시험' });
    const ids = await source.list({ box: 'all', text: '등산', limit: 10 });
    expect((await source.summaries(ids)).map((m) => m.subject).sort()).toEqual(['Re: 토요일 등산 모임', '토요일 등산 모임']);
    expect((await source.message(ids[0]!))!.body).toContain('9시');
    const old = await source.list({ box: 'inbox', until: new Date(Date.now() - 100 * 86_400_000), limit: 10 });
    expect(old).toEqual(['inbox:1001:1']);
    expect(await source.changes(null, 10)).toEqual({ ids: [], cursor: '1001:7' });
    expect(await source.changes('1001:5', 10)).toEqual({ ids: ['inbox:1001:7', 'inbox:1001:6'], cursor: '1001:7' });
    await source.close();
  });
});

describe('노드를 거치는 네이버', () => {
  const node = new FakeConnectedVault();
  const at = (days: number) => new Date(Date.now() - days * 86_400_000).toUTCString();
  const mailOf = (folder: string, uid: number, subject: string, body: string, days = 1) => ({
    folder,
    uid,
    raw: `From: Friend <friend@example.test>\r\nSubject: ${subject}\r\nDate: ${at(days)}\r\nMessage-ID: <m${folder}-${uid}@test>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`,
  });
  let nodeDeps: FeatureDeps;

  beforeAll(() => {
    const connect = loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate' });
    nodeDeps = { ...deps, connect, vault: node };
  });

  /** 앱이 노드용 기록을 만들어 보낸 흐름. */
  async function held(o: { userId?: string; kind?: 'app_password' } = {}) {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const signPk = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
    const userId = o.userId ?? (await newSettingUser(e));
    const keyId = `fake-${userId}`;
    await e.t.db.insert(vaultKeys).values({ userId, keyId, signPk, logPk: 'x' }).onConflictDoUpdate({ target: vaultKeys.userId, set: { signPk } });
    const record = fakeRecord({ id: `held-${Math.random()}`, userId, keyId, kind: 'app_password' });
    const bind = sign(null, itemBindBytes({ userId, recordIds: [record.id], sites: ['naver.com'], allowPlain: false }), privateKey).toString('base64url');
    const state = `held-${Math.random()}`;
    await e.t.db.insert(connectFlows).values({ state, userId, sessionId: crypto.randomUUID(), codeVerifier: '', appChallenge: NAVER_FLOW, code: JSON.stringify({ email: 'user@naver.com', record, bind }), expiresAt: new Date(Date.now() + 600_000) });
    await linkFeature.connectJobs!.complete!(nodeDeps, { kind: 'complete', userId, flowState: state });
    return userId;
  }

  it('노드가 로그인해 보고, 비밀번호를 꺼내지 않고 보낸이·제목으로 찾아 읽는다', async () => {
    await e.t.db.delete(connections);
    node.mailIdentity = null;
    const refused = await held();
    expect([await rows(refused), await failure(refused)]).toEqual([[], { provider: 'naver', reason: 'auth' }]);

    node.mailIdentity = 'user@naver.com';
    const userId = await held();
    const [row] = await rows(userId);
    expect(row).toMatchObject({ status: 'connected', keyRecord: { kind: 'app_password', provider: 'naver_mail' } });

    // 쪽(50통)을 넘는 편지함.
    node.mailbox = [
      ...Array.from({ length: 60 }, (_, i) => mailOf('INBOX', i + 1, `hiking ${i + 1}`, 'see you')),
      mailOf('INBOX', 61, 'hello', 'hiking only in the body'),
      mailOf('Sent Messages', 3, 'Re: hiking', 'ok'),
    ];
    const source = await openMailSource(nodeDeps, { userId, connectionId: row!.id, context: '시험' });
    const ids = await source.list({ box: 'all', text: 'hiking', limit: 100 });
    expect(ids).toHaveLength(61);
    expect([ids.includes('inbox:1:61'), ids.includes('sent:1:3')]).toEqual([false, true]);
    expect((await source.message('inbox:1:61'))!.body).toContain('only in the body');
    expect(await source.changes('1:59', 10)).toEqual({ ids: ['inbox:1:61', 'inbox:1:60'], cursor: '1:61' });
    await source.close();
    expect(node.mailRequests.some((r) => r.action === 'search' && r.before_uid !== undefined)).toBe(true);
    expect(node.calls.filter((c) => c.method === 'release')).toEqual([]);

    const mail = (await openNodeNaver(nodeDeps, { userId, connectionId: row!.id, context: '시험' }))!;
    expect(await mail.submit(['friend@example.test'], Buffer.from('Subject: x\r\n\r\nhi\r\n'))).toBe(true);
    expect(node.submitted).toHaveLength(1);

    node.off.add(userId);
    await expect(openNaverMail(nodeDeps, { userId, connectionId: row!.id, context: '시험' })).rejects.toMatchObject({ reason: 'locked' });
    node.off.delete(userId);
    node.mailIdentity = null;
    const again = await openNaverMail(nodeDeps, { userId, connectionId: row!.id, context: '시험' });
    await expect(again.list('inbox')).rejects.toMatchObject({ reason: 'reconnect' });
    expect((await rows(userId))[0]).toMatchObject({ status: 'reconnect', keyRecord: null });
  });

  it('카드로 보낸 메일은 노드가 보내고, 첨부는 노드가 읽은 원문에서 꺼낸다', async () => {
    await e.t.db.delete(connections);
    node.mailIdentity = 'user@naver.com';
    const userId = await held();
    const [row] = await rows(userId);
    const o = { userId, connectionId: row!.id, context: '시험' };
    const sink = await openMailSink(nodeDeps, o);
    const before = node.submitted.length;
    await sink.send({ from: 'user@naver.com', to: ['friend@example.test'], cc: [], bcc: ['hidden@example.test'], subject: '안녕', body: '본문', attachments: [] });
    const sent = node.submitted.at(-1)!;
    expect([node.submitted.length - before, sent.recipients]).toEqual([1, ['friend@example.test', 'hidden@example.test']]);
    // 노드는 ASCII 만 받고, 숨은 참조는 머리말에 싣지 않는다.
    expect([[...sent.message].every((c) => c.charCodeAt(0) < 128), sent.message.includes('hidden@')]).toEqual([true, false]);

    const raw = [
      'From: friend@example.test', 'Subject: file', `Date: ${at(1)}`, 'Content-Type: multipart/mixed; boundary="b"', '',
      '--b', 'Content-Type: text/plain', '', 'see', '--b', 'Content-Type: text/plain', 'Content-Disposition: attachment; filename="a.txt"', '', 'data', '--b--', '',
    ].join('\r\n');
    node.mailbox = [mailOf('INBOX', 1, 'plain', 'no file'), { folder: 'INBOX', uid: 2, raw }];
    const source = await openMailSource(nodeDeps, o);
    expect(await source.list({ box: 'inbox', attachment: true, limit: 10 })).toEqual(['inbox:1:2']);
    expect((await source.attachments!('inbox:1:2')).map((f) => f.name)).toEqual(['a.txt']);
    await source.close();
    expect(node.calls.filter((c) => c.method === 'release')).toEqual([]);
  });

  it('옛 앱이 만든 연결은 비밀번호를 들고 있지 않고 확인마다 꺼낸다', async () => {
    await e.t.db.delete(connections);
    const userId = await submitted();
    const [row] = await rows(userId);
    const record = row!.keyRecord as { id: string };
    await e.t.db.update(connections).set({ keyRecord: { ...record, release: true } }).where(eq(connections.id, row!.id));
    await e.t.db.update(vaultKeys).set({ accessUntil: new Date(Date.now() + 3_600_000) }).where(eq(vaultKeys.userId, userId));
    node.put(userId, record.id, 'value', 'fake-app-password');
    const check = () => watchSecret(nodeDeps, { id: row!.id, userId });
    expect(await check()).toMatchObject({ provider: 'naver', password: 'fake-app-password' });
    await check();
    expect(node.calls.filter((c) => c.method === 'release')).toHaveLength(2);
  });

  it('노드를 거치기 전에 저장한 연결은 다시 연결하게 한다', async () => {
    await e.t.db.delete(connections);
    const userId = await submitted();
    const [row] = await rows(userId);
    await expect(openNaverMail(nodeDeps, { userId, connectionId: row!.id, context: '시험' })).rejects.toMatchObject({ reason: 'reconnect' });
    expect((await rows(userId))[0]).toMatchObject({ status: 'reconnect' });
  });
});

describe('IMAP 어댑터', () => {
  it('읽기 명령만 보내고 한글 머리말·본문을 푼다', async () => {
    const mail = await imapLogin(deps.connect.naverImap, DEV_IMAP_ACCOUNT.email, DEV_IMAP_ACCOUNT.password);
    const since = new Date(Date.now() - 90 * 86_400_000);
    const inbox = await mail.list('inbox', { since });
    expect(inbox).toEqual({ uidValidity: 1001, uids: [7, 6, 5, 4, 3, 2] });
    expect((await mail.list('inbox', { afterUid: 5 })).uids).toEqual([7, 6]);
    expect((await mail.list('inbox', { afterUid: 7 })).uids).toEqual([]);
    expect((await mail.list('inbox', { text: '등산' })).uids).toEqual([2]);
    const [korean, html] = await mail.fetch('inbox', [6, 7]);
    expect(korean).toMatchObject({ uid: 6, subject: '회의 일정 안내', text: '다음 주 화요일 오후 3시 회의실에서 봅니다.', from: { address: 'team@example.com' } });
    expect(html).toMatchObject({ uid: 7, from: { name: '동네서점' }, text: '주문하신 책이 도착 했어요.' });
    expect(Date.now() - html!.date.getTime()).toBeLessThan(2 * 86_400_000);
    const sent = await mail.list('sent');
    expect((await mail.fetch('sent', sent.uids))[0]).toMatchObject({ to: [{ address: 'seoyeon@example.com' }], text: '좋아요, 9시에 갈게요.' });
    await mail.close();
    expect(imap.hits).toMatchObject({ write: 0 });
  });
});

describe('네이버 첫 읽기', () => {
  it('읽는 모델이 메일을 읽고 새 메일 위치를 남긴다', async () => {
    await e.t.db.delete(connections);
    const userId = await submitted();
    const [job] = await e.t.db.select({ id: syncJobs.id, connectionId: syncJobs.connectionId }).from(syncJobs).innerJoin(connections, eq(connections.id, syncJobs.connectionId)).where(eq(connections.userId, userId));
    const scripted = scriptedRouter(() => textReply('{"memories":[{"kind":"interest","text":"등산을 좋아함"}]}'));
    const reading: FeatureDeps = { ...deps, router: scripted.router, connect: { ...deps.connect, personalDataProviders: ['anthropic'] }, queues: { ...e.queues, sync: { add: async () => {} } as never } };
    await runSync(reading, { userId, syncJobId: job!.id });
    expect(scripted.seen[0]!.json).toContain('등산 모임');
    expect(await e.t.db.select().from(syncJobs).where(eq(syncJobs.id, job!.id))).toMatchObject([{ status: 'done' }]);
    expect((await rows(userId))[0]!.cursors).toEqual({ mail: '1001:7', read: { mail: true, calendar: false }, greet: { mail: true } });
    expect(await e.t.db.select({ source: memories.source }).from(memories).where(eq(memories.userId, userId))).toEqual([{ source: 'naver' }]);
  });
});

describe('네이버 연결 직후의 먼저 짚기', () => {
  it('연결 직후의 먼저 짚기는 평소 읽기처럼 대량 메일을 읽는 모델에 넣지 않는다', async () => {
    // 가짜 서버의 계정은 하나라 앞 시험의 연결을 지우고 붙인다.
    await e.t.db.delete(connections).where(eq(connections.accountEmail, DEV_IMAP_ACCOUNT.email));
    const userId = await submitted();
    imap.deliver({ from: ['쇼핑몰', 'shop@example.com'], subject: '마감 임박 할인', body: '오늘까지예요.', list: true });
    imap.deliver({ from: ['관리사무소', 'office@example.com'], subject: '관리비 납부 안내', body: '이달 말까지 내 주세요.' });
    const scripted = scriptedRouter(() => textReply('[]'));
    const reading: FeatureDeps = { ...deps, router: scripted.router, connect: { ...deps.connect, personalDataProviders: ['anthropic'] } };
    await greetMail(reading, (await rows(userId))[0]!, { timeZone: 'Asia/Seoul', context: '시험', retry: false }).catch(() => {});
    expect(scripted.seen[0]!.json).toContain('관리비 납부 안내');
    expect(scripted.seen[0]!.json).not.toContain('마감 임박 할인');
  });
});
