// 네이버 메일의 보내기·첨부 읽기(명세 21 §7). IMAP·SMTP 는 가짜 서버, 비밀 보관은 가짜, 모델은 목 모델.
import { generateKeyPairSync, sign } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, connectFlows, connections, messages, pendingActions, users, vaultKeys } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { loadConnectSettings, NAVER_FLOW, type MailSendCardState } from '@pickle/protocol';
import { MemoryStore } from '@pickle/storage';
import { itemBindBytes } from '@pickle/vault';
import { fakeRecord, FakeSecretVault } from '@pickle/vault/testing';
import { DEV_IMAP_ACCOUNT, startDevImap, type DevImap } from '../../../api/src/dev/devImap.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import type { FeatureDeps, Features } from '@pickle/core/base/feature.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { NAVER_ONLY_TEXT, NAVER_SEND_FAILED_TEXT } from '../../src/connect/naver.js';
import { changeMailFeature } from '../../src/connect/changeMail.js';
import { sendMailFeature, SENT_TEXT, UNKNOWN_TEXT } from '../../src/connect/sendMail.js';
import { openMailSource } from '../../src/connect/sources.js';
import { scriptedRouter, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let imap: DevImap;
let deps: FeatureDeps;
let features: Features;
let userId: string;
let connectionId: string;
const vault = new FakeSecretVault();
let next: Array<{ id: string; name: string; input: unknown }> = [];
const scripted = scriptedRouter((p) => (p.roles.at(-1) === 'tool' ? textReply('알겠어요') : toolReply(next)));

beforeAll(async () => {
  e = await createEnv();
  imap = await startDevImap({ host: '127.0.0.1', port: 0, httpPort: 0, smtpPort: 0 });
  const connect = loadConnectSettings({
    PERSONAL_DATA_PROVIDERS: 'anthropic', CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', DEV_IMAP_ALLOW: '1',
    NAVER_IMAP_HOST: '127.0.0.1', NAVER_IMAP_PORT: String(imap.port), NAVER_SMTP_HOST: '127.0.0.1', NAVER_SMTP_PORT: String(imap.smtpPort),
  });
  deps = { db: e.t.db, redis: e.redis, now: () => new Date(), router: scripted.router, connect, queues: e.queues, vault, push: { sendNotice: async () => {} } as never, store: new MemoryStore() };
  features = { list: [linkFeature, sendMailFeature, changeMailFeature], deps };

  // 앱처럼 비밀번호를 기록으로 맡기고 서명해 연결한다.
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  const keyId = `fake-${userId}`;
  await e.t.db.insert(vaultKeys).values({ userId, keyId, signPk: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url'), logPk: 'x' });
  const record = fakeRecord({ id: 'naver-record', userId, keyId });
  vault.put(userId, record.id, 'value', DEV_IMAP_ACCOUNT.password);
  const bind = sign(null, itemBindBytes({ userId, recordIds: [record.id], sites: ['naver.com'], allowPlain: false }), privateKey).toString('base64url');
  const payload = { email: DEV_IMAP_ACCOUNT.email, record, bind };
  await e.t.db.insert(connectFlows).values({ state: 'naver-send', userId, sessionId: crypto.randomUUID(), codeVerifier: '', appChallenge: NAVER_FLOW, code: JSON.stringify(payload), expiresAt: new Date(Date.now() + 600_000) });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: 'naver-send' });
  [{ id: connectionId }] = (await e.t.db.select({ id: connections.id }).from(connections).where(eq(connections.userId, userId))) as [{ id: string }];
});
afterAll(async () => {
  imap.close();
  await e.close();
});

async function say(input: Record<string, unknown>, text: string) {
  next = [{ id: crypto.randomUUID(), name: 'propose_mail', input }];
  const posted = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: crypto.randomUUID() });
  await createTurnRunner(scripted.router, { features })({ db: e.t.db, redis: e.redis }, userId, posted.message.id);
}
const actions = () => e.t.db.select().from(pendingActions).where(eq(pendingActions.userId, userId)).orderBy(asc(pendingActions.createdAt), asc(pendingActions.id));
const latest = async () => (await actions()).filter((a) => a.kind === 'mail_send').at(-1)!;
const cardOf = async (actionId: string) => (await e.t.db.select().from(cards).where(eq(cards.userId, userId))).map((c) => c.state as MailSendCardState).find((c) => c.actionId === actionId)!;
async function approve(actionId: string) {
  const a = (await actions()).find((v) => v.id === actionId)!;
  await e.t.db.update(pendingActions).set({ state: 'approved', version: a.version + 1, payload: { ...(a.payload as object), approvedAt: new Date().toISOString() } }).where(eq(pendingActions.id, a.id));
  await sendMailFeature.connectJobs!.mail_send!(deps, { kind: 'mail_send', userId, actionId });
}
const open = () => ({ userId, connectionId, context: '시험' });

const NEW = { kind: 'new', to: ['kim@example.org'], subject: '회의 자료', body: '자료를 보냅니다.\n.점으로 시작하는 줄', quote: '메일 보내' };
const ASK = 'kim@example.org 에게 lee@example.org 숨은참조로 회의 자료 메일 보내 줘';

describe('네이버 메일 보내기', () => {
  it('카드의 값 그대로 SMTP 로 한 번 보내고, 숨은 참조는 머리말에 싣지 않는다', async () => {
    await say({ ...NEW, bcc: ['lee@example.org'] }, ASK);
    const action = await latest();
    await approve(action.id);
    await sendMailFeature.connectJobs!.mail_send!(deps, { kind: 'mail_send', userId, actionId: action.id });
    expect(imap.sent).toHaveLength(1);
    expect(imap.sent[0]).toMatchObject({ from: DEV_IMAP_ACCOUNT.email, to: ['kim@example.org', 'lee@example.org'] });
    expect(imap.sent[0]!.data).not.toMatch(/^Bcc:/m);
    expect(await cardOf(action.id)).toMatchObject({ status: 'done', statusText: SENT_TEXT });
  });

  it('로그인이 거절되면 SMTP 사용 설정을 안내하고 다시 누를 수 있다. 답이 없으면 다시 보내지 않는다', async () => {
    await say({ ...NEW, subject: '둘째' }, ASK);
    const first = await latest();
    imap.failSend('auth');
    await approve(first.id);
    expect(await cardOf(first.id)).toMatchObject({ status: 'failed', statusText: NAVER_SEND_FAILED_TEXT });
    await approve(first.id);
    expect(imap.sent).toHaveLength(2);

    await say({ ...NEW, subject: '셋째' }, ASK);
    const second = await latest();
    imap.failSend('drop');
    await approve(second.id);
    expect(await cardOf(second.id)).toMatchObject({ status: 'expired', statusText: UNKNOWN_TEXT });
    await sendMailFeature.connectJobs!.mail_send!(deps, { kind: 'mail_send', userId, actionId: second.id });
    expect(imap.sent).toHaveLength(3);
  });

  it('편지함은 바꾸지 않는다: 바꾸기와 임시보관은 읽고 보내기만 된다고 답한다', async () => {
    const answered = async () => ((await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).at(-1)!.body as { text?: string }).text;
    await say({ ...NEW, subject: '초안', draft: true, quote: '임시보관에' }, 'kim@example.org 회의 자료 메일 임시보관에 저장해 줘');
    expect(await answered()).toBe(NAVER_ONLY_TEXT);
    next = [{ id: crypto.randomUUID(), name: 'change_mail', input: { action: 'trash', subject: '진료', quote: '휴지통에 버려' } }];
    const posted = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '진료 메일 휴지통에 버려 줘' }, clientId: crypto.randomUUID() });
    await createTurnRunner(scripted.router, { features })({ db: e.t.db, redis: e.redis }, userId, posted.message.id);
    expect(await answered()).toBe(NAVER_ONLY_TEXT);
    expect(imap.sent).toHaveLength(3);
    expect(imap.hits.write).toBe(0);
  });
});

describe('네이버 메일 첨부', () => {
  it('첨부가 있는 메일을 찾고 파일을 읽는다', async () => {
    imap.deliver({ from: ['박지호', 'jiho@example.com'], subject: '회의 안건', body: '첨부를 봐 주세요.', attachment: { name: '안건.txt', text: '1. 예산' } });
    const source = await openMailSource(deps, open());
    const ids = await source.list({ box: 'inbox', attachment: true, limit: 5 });
    expect((await source.summaries(ids)).map((m) => m.subject)).toEqual(['회의 안건']);
    const [file] = await source.attachments!(ids[0]!);
    expect(file).toMatchObject({ name: '안건.txt', mime: 'text/plain' });
    expect(Buffer.from(await file!.load()).toString('utf8')).toBe('1. 예산');
    await source.close();
  });
});
