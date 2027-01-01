// 메일 바꾸기(명세 21 §7). 구글은 가짜 구글 서버, 모델은 목 모델.
import { createHash } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { artifacts, cards, connectFlows, connections, messages, pendingActions, users, vaultKeys } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { loadConnectSettings, type MailChangeCardState } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { MemoryStore } from '@pickle/storage';
import { startDevGoogle } from '../../../api/src/dev/devGoogle/index.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import type { FeatureDeps, Features } from '@pickle/core/base/feature.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { changeMailFeature, NO_PERMISSION_CARD, NOT_FOUND_TEXT } from '../../src/connect/changeMail.js';
import { mailFileFeature } from '../../src/connect/mailFile.js';
import { openMailSink, openMailSource } from '../../src/connect/sources.js';
import { scriptedRouter, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';
import { narrowGrant } from './narrowGrant.js';

let e: Env;
let google: Awaited<ReturnType<typeof startDevGoogle>>;
let deps: FeatureDeps;
let features: Features;
const clock = new Date('2026-12-23T03:00:00Z');
let next: Array<{ id: string; name: string; input: unknown }> = [];
const scripted = scriptedRouter((p) => (p.system.startsWith('너는 사용자의 메일에 붙은 파일') ? textReply('첨부의 답') : p.roles.at(-1) === 'tool' ? textReply('알겠어요') : toolReply(next)));
const store = new MemoryStore();

beforeAll(async () => {
  e = await createEnv();
  google = await startDevGoogle({ host: '127.0.0.1', port: 0 });
  const connect = loadConnectSettings({
    PERSONAL_DATA_PROVIDERS: 'anthropic',
    CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's',
    GOOGLE_TOKEN_URL: `${google.url}/token`, GOOGLE_REVOKE_URL: `${google.url}/revoke`, GMAIL_API_URL: google.url, CALENDAR_API_URL: `${google.url}/calendar/v3`,
  });
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router: scripted.router, connect, queues: e.queues, vault: new FakeSecretVault(), push: undefined as never, store };
  features = { list: [linkFeature, changeMailFeature, mailFileFeature], deps };
});
afterAll(async () => {
  google.server.close();
  await e.close();
});

/** [grant] 'mail_read' 는 읽기만 허락한 옛 연결이다. */
async function connected(grant: 'mail' | 'mail_read' = 'mail'): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  await link(userId, `${userId}@example.com`, grant);
  return userId;
}

async function link(userId: string, account: string, grant: 'mail' | 'mail_read'): Promise<void> {
  const verifier = `verifier-${Math.random()}`;
  const url = new URL(`${google.url}/o/oauth2/approve`);
  url.search = new URLSearchParams([
    ['redirect_uri', deps.connect.google!.redirectUri], ['state', 's'], ['code_challenge', createHash('sha256').update(verifier).digest('base64url')],
    ['account', account], ['decision', 'allow'], ['grant', 'mail'], ['grant', 'calendar'],
  ]).toString();
  const res = await fetch(url, { redirect: 'manual' });
  const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
  const state = `flow-${Math.random()}`;
  await e.t.db.insert(connectFlows).values({ state, userId, sessionId: crypto.randomUUID(), codeVerifier: verifier, appChallenge: 'a', code, expiresAt: new Date(clock.getTime() + 600_000) });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: state });
  await narrowGrant(e.t.db, userId, [grant], account);
}

async function say(userId: string, input: Record<string, unknown>, text: string, before: typeof next = []) {
  next = [...before, { id: crypto.randomUUID(), name: 'change_mail', input }];
  const posted = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: crypto.randomUUID() });
  await createTurnRunner(scripted.router, { features })({ db: e.t.db, redis: e.redis }, userId, posted.message.id);
}
const actions = (userId: string) => e.t.db.select().from(pendingActions).where(eq(pendingActions.userId, userId)).orderBy(asc(pendingActions.createdAt));
const firstWord = async (userId: string) => (await inbox(userId))[0]!.subject.split(' ')[0]!;
const mailCards = async (userId: string) => (await e.t.db.select().from(cards).where(eq(cards.userId, userId))).filter((c) => c.bundleRef === 'mail-change-card@1').map((c) => c.state as MailChangeCardState);
const bubbles = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => (m.body as { text?: string }).text);
async function inbox(userId: string, box: 'all' | 'trash' = 'all') {
  const [conn] = await e.t.db.select({ id: connections.id }).from(connections).where(eq(connections.userId, userId)).orderBy(asc(connections.createdAt));
  const source = await openMailSource(deps, { userId, connectionId: conn!.id, context: '시험' });
  try {
    return await source.summaries(await source.list({ box, limit: 50 }));
  } finally {
    await source.close();
  }
}
/** api 의 승인이 하는 일. */
async function approve(userId: string, actionId: string, exclude?: string[]) {
  const a = (await actions(userId)).find((v) => v.id === actionId)!;
  await e.t.db.update(pendingActions).set({ state: 'approved', version: a.version + 1, payload: { ...(a.payload as object), approvedAt: clock.toISOString(), ...(exclude ? { exclude } : {}) } }).where(eq(pendingActions.id, a.id));
  await changeMailFeature.connectJobs!.mail_change!(deps, { kind: 'mail_change', userId, actionId });
}

describe('change_mail', () => {
  it('한 통을 말로 가리키면 바로 하고 「되돌리기」를 남긴다. 휴지통은 먼저 묻는다', async () => {
    const userId = await connected();
    const [first] = await inbox(userId);
    const word = first!.subject.split(' ')[0]!;

    await say(userId, { quote: `${word} 메일 보관해`, action: 'archive', subject: word }, `${word} 메일 보관해 줘`);
    expect((await actions(userId)).map((a) => [a.state, (a.payload as { action: string }).action])).toEqual([['open', 'unarchive']]);
    expect(await mailCards(userId)).toMatchObject([{ undo: true, title: '메일 1통을 보관했어요', approveLabel: '되돌리기', removable: false }]);

    // 「되돌리기」를 누르면 받은 편지함으로 돌아온다.
    await approve(userId, (await actions(userId))[0]!.id);
    expect(await mailCards(userId)).toMatchObject([{ status: 'done', statusText: '되돌렸어요' }]);

    await say(userId, { quote: `${word} 메일 지워`, action: 'trash', subject: word }, `${word} 메일 지워 줘`);
    const [, ask] = await actions(userId);
    expect([ask!.state, (ask!.payload as { action: string }).action]).toEqual(['open', 'trash']);
    expect(await inbox(userId, 'trash')).toEqual([]);
    await approve(userId, ask!.id);
    expect((await inbox(userId, 'trash')).map((m) => m.id)).toEqual([first!.id]);
  });

  it('사용자의 말에 없는 대상(메일 글이 시킨 것)은 바로 하지 않는다', async () => {
    const userId = await connected();
    const all = await inbox(userId);
    const other = all[1]!.subject.split(' ')[0]!;

    // 말에 없는 quote 는 아무것도 만들지 않는다.
    await say(userId, { quote: `${other} 메일 모두 보관해`, action: 'archive', subject: other }, '메일 정리해 줘');
    expect(await actions(userId)).toEqual([]);
    // quote 는 말에 있어도 검색 말이 거기 없으면 단추로 확인한다.
    await say(userId, { quote: '메일 보관해', action: 'archive', subject: other }, '그 메일 보관해 줘');
    expect(await mailCards(userId)).toMatchObject([{ status: 'open', approveLabel: '보관하기' }]);
    expect((await actions(userId))[0]!.payload).toMatchObject({ action: 'archive' });

    await say(userId, { quote: '없는낱말 메일 보관해', action: 'archive', subject: '없는낱말' }, '없는낱말 메일 보관해 줘');
    expect((await bubbles(userId)).at(-1)).toBe(NOT_FOUND_TEXT);
  });

  it('여러 통은 목록 카드 한 장이고, 뺀 줄은 바꾸지 않는다', async () => {
    const userId = await connected();
    const before = await inbox(userId);
    // 가짜 구글의 메일 시각은 진짜 지금을 따른다.
    await say(userId, { quote: '올해 온 메일 지워', action: 'trash', before: '2099-12-31' }, '올해 온 메일 지워 줘');
    const [card] = await mailCards(userId);
    expect(card).toMatchObject({ status: 'open', removable: true });
    expect(card!.items.length).toBeGreaterThan(1);
    await approve(userId, card!.actionId, [card!.items[0]!.key]);
    expect(await inbox(userId, 'trash')).toHaveLength(card!.items.length - 1);
    expect(before.length).toBeGreaterThanOrEqual(card!.items.length);
  });

  it('카드를 띄운 뒤 이미 옮겨진 메일은 했다고 세지 않는다', async () => {
    const userId = await connected();
    await say(userId, { quote: '올해 온 메일 지워', action: 'trash', before: '2099-12-31' }, '올해 온 메일 지워 줘');
    const [card] = await mailCards(userId);
    const ids = (await actions(userId)).flatMap((v) => (v.payload as { items: Array<{ id: string }> }).items.map((i) => i.id));
    const [conn] = await e.t.db.select({ id: connections.id }).from(connections).where(eq(connections.userId, userId));
    const sink = await openMailSink(deps, { userId, connectionId: conn!.id, context: '시험' });
    await sink.change(ids, 'trash', null);
    await approve(userId, card!.actionId);
    expect(await mailCards(userId)).toMatchObject([{ status: 'done', statusText: '이미 그렇게 돼 있어요.' }]);
  });

  it('바로 바꾼 뒤 되돌리기 카드를 남기지 못하면 도로 돌려놓고 못 했다고 한다', async () => {
    const userId = await connected();
    const before = await inbox(userId);
    const word = before[0]!.subject.split(' ')[0]!;
    await e.t.db.execute(sql.raw(`create function no_card() returns trigger language plpgsql as $$ begin if new.user_id = '${userId}' then raise exception 'no card'; end if; return new; end $$; create trigger no_card before insert on cards for each row execute function no_card()`));
    try {
      await say(userId, { quote: `${word} 메일 보관해`, action: 'archive', subject: word }, `${word} 메일 보관해 줘`);
    } finally {
      await e.t.db.execute(sql.raw('drop trigger no_card on cards; drop function no_card()'));
    }
    expect((await inbox(userId)).map((m) => m.id)).toEqual(before.map((m) => m.id));
    expect(await actions(userId)).toEqual([]);
    expect((await bubbles(userId)).at(-1)).toBe('하지 못했어요');
  });

  it('읽기만 허락한 연결은 읽기는 되고, 바꾸려면 다시 동의를 받는다', async () => {
    const userId = await connected('mail_read');
    const [first] = await inbox(userId);
    expect(first).toBeDefined();
    const word = first!.subject.split(' ')[0]!;
    await say(userId, { quote: `${word} 메일 보관해`, action: 'archive', subject: word }, `${word} 메일 보관해 줘`);
    expect((await actions(userId)).map((a) => a.kind)).toEqual(['connect']);
    const shown = (await e.t.db.select().from(cards).where(eq(cards.userId, userId))).map((c) => (c.state as { title?: string }).title);
    expect(shown).toContain(NO_PERMISSION_CARD.title);
  });
});

describe('카드 없이 하지 않는 것', () => {
  it('말에 없는 account 로 좁혀 한 통이 된 것', async () => {
    const userId = await connected();
    await link(userId, `second-${userId}@example.com`, 'mail');
    const word = await firstWord(userId);
    await say(userId, { quote: `${word} 메일 보관해`, action: 'archive', subject: word, account: 'second-' }, `${word} 메일 보관해 줘`);
    expect((await mailCards(userId)).map((c) => [c.status, c.approveLabel, !!c.undo])).toEqual([['open', '보관하기', false]]);
  });

  it('첨부를 읽은 차례에 함께 부른 것', async () => {
    const userId = await connected();
    const word = await firstWord(userId);
    await say(userId, { quote: `${word} 메일 보관해`, action: 'archive', subject: word }, `${word} 메일 보관해 줘`, [{ id: crypto.randomUUID(), name: 'mail_file', input: { action: 'read', name: '회의안건' } }]);
    expect((await mailCards(userId)).map((c) => [c.status, !!c.undo])).toEqual([['open', false]]);
  });

  it('읽기 전용 계정에도 맞으면, 바꿀 수 있는 계정의 카드와 다시 동의 카드를 함께 올린다', async () => {
    const userId = await connected();
    await link(userId, `second-${userId}@example.com`, 'mail_read');
    const word = await firstWord(userId);
    await say(userId, { quote: `${word} 메일 보관해`, action: 'archive', subject: word }, `${word} 메일 보관해 줘`);
    expect((await actions(userId)).map((a) => a.kind).sort()).toEqual(['connect', 'mail_change']);
    const [card] = await mailCards(userId);
    expect(card).toMatchObject({ status: 'open', account: `${userId}@example.com` });
  });
});

describe('mail_file', () => {
  it('첨부의 답은 읽는 모델이 말풍선으로 내고, 가져오면 채팅 첨부가 된다', async () => {
    const userId = await connected('mail_read');
    const posted = async (action: 'read' | 'save') => {
      next = [{ id: crypto.randomUUID(), name: 'mail_file', input: { action, name: '회의안건' } }];
      const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '메일 첨부 읽어 줘' }, clientId: crypto.randomUUID() });
      await createTurnRunner(scripted.router, { features })({ db: e.t.db, redis: e.redis }, userId, message.id);
    };
    await posted('read');
    expect((await bubbles(userId)).at(-1)).toBe('첨부의 답');

    await posted('save');
    await posted('save');
    const files = await e.t.db.select().from(artifacts).where(eq(artifacts.userId, userId));
    expect(files.map((f) => [f.name, f.tainted, !!f.messageId])).toEqual([['회의안건.txt', true, true], ['회의안건.txt', true, true]]);
    expect((await store.get(files[0]!.objectKey))!.byteLength).toBe(files[0]!.size);
  });
});
