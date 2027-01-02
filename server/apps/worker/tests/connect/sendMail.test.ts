// 메일 보내기(명세 21 §7). 구글은 가짜 구글 서버, 모델은 목 모델.
import { createHash } from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { artifacts, cards, connectFlows, messages, pendingActions, schedules, users, vaultKeys } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { loadConnectSettings, type MailSendCardState } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { MemoryStore } from '@pickle/storage';
import { startDevGoogle } from '../../../api/src/dev/devGoogle/index.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import type { FeatureDeps, Features } from '@pickle/core/base/feature.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { NO_PERMISSION_CARD } from '../../src/connect/changeMail.js';
import { NO_ADDRESS_TEXT, replyFields, SEND_LIMIT_TEXT, sendMailFeature, SENT_TEXT, UNKNOWN_TEXT } from '../../src/connect/sendMail.js';
import { openMailSource } from '../../src/connect/sources.js';
import { scriptedRouter, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';
import { narrowGrant } from './narrowGrant.js';

let e: Env;
let google: Awaited<ReturnType<typeof startDevGoogle>>;
let deps: FeatureDeps;
let features: Features;
const clock = new Date('2026-12-23T03:00:00Z');
let next: Array<{ id: string; name: string; input: unknown }> = [];
const scripted = scriptedRouter((p) => (p.system.startsWith('너는 사용자를 대신해 메일 본문') ? textReply('고친 본문') : p.roles.at(-1) === 'tool' ? textReply('알겠어요') : toolReply(next)));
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
  features = { list: [linkFeature, sendMailFeature], deps };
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

async function say(userId: string, input: Record<string, unknown>, text: string) {
  next = [{ id: crypto.randomUUID(), name: 'propose_mail', input }];
  const posted = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: crypto.randomUUID() });
  await createTurnRunner(scripted.router, { features })({ db: e.t.db, redis: e.redis }, userId, posted.message.id);
}
const actions = (userId: string) => e.t.db.select().from(pendingActions).where(eq(pendingActions.userId, userId)).orderBy(asc(pendingActions.createdAt), asc(pendingActions.id));
const sends = async (userId: string) => (await actions(userId)).filter((a) => a.kind === 'mail_send');
const sendCards = async (userId: string) => (await e.t.db.select().from(cards).where(eq(cards.userId, userId))).filter((c) => c.bundleRef === 'mail-send-card@1').map((c) => c.state as MailSendCardState);
const cardOf = async (userId: string, actionId: string) => (await sendCards(userId)).find((c) => c.actionId === actionId)!;
const bubbles = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => (m.body as { text?: string }).text);

interface Sent {
  account: string;
  draft: boolean;
  threadId: string | null;
  raw: string;
}
const outbox = async (userId: string) => ((await (await fetch(`${google.url}/__dev/mail/sent`)).json()) as { sent: Sent[] }).sent.filter((m) => m.account === `${userId}@example.com`);
const failNext = (status: number) => fetch(`${google.url}/__dev/mail/fail`, { method: 'POST', body: JSON.stringify({ status }) });
const head = (raw: string, name: string) => new RegExp(`^${name}: (.*)$`, 'm').exec(raw)?.[1]?.trim();
const textOf = (raw: string) => Buffer.from(/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]*)/.exec(raw)![1]!, 'base64').toString('utf8');

/** api 의 승인이 하는 일. */
async function approve(userId: string, actionId: string, pick?: string) {
  const a = (await actions(userId)).find((v) => v.id === actionId)!;
  await e.t.db.update(pendingActions).set({ state: 'approved', version: a.version + 1, payload: { ...(a.payload as object), approvedAt: clock.toISOString(), ...(pick ? { pick } : {}) } }).where(eq(pendingActions.id, a.id));
  await run(userId, actionId);
}
const run = (userId: string, actionId: string) => sendMailFeature.connectJobs!.mail_send!(deps, { kind: 'mail_send', userId, actionId });

const NEW = { kind: 'new', to: ['kim@example.org'], subject: '회의 자료', body: '자료를 보냅니다.', quote: '메일 보내' };
const ASK = 'kim@example.org 에게 회의 자료 메일 보내 줘';

describe('propose_mail', () => {
  it('답이 필요한 메일은 보낸 뒤에 그 대화의 답장 확인을 다음 날 09:00 에 잡고, 아니면 잡지 않는다', async () => {
    const userId = await connected();
    const planned = () => e.t.db.select().from(schedules).where(eq(schedules.userId, userId));
    await say(userId, NEW, ASK);
    await approve(userId, (await sends(userId)).at(-1)!.id);
    expect(await planned()).toEqual([]);

    await say(userId, { ...NEW, subject: '견적 문의', expectReplyBy: '' }, ASK);
    const [, action] = await sends(userId);
    expect(await planned()).toEqual([]);
    await approve(userId, action!.id);
    const [s] = await planned();
    expect(s).toMatchObject({ kind: 'check_reply', instruction: 'kim@example.org · 견적 문의', target: { origin: 'reply_check', since: clock.toISOString() } });
    expect((s!.target as { thread: string }).thread).toMatch(/^sent-thread-\d+$/);
    // 답이 오기 전의 확인도 새 대화를 읽을 수 있어야 한다.
    const { connectionId, thread } = s!.target as { connectionId: string; thread: string };
    const source = await openMailSource(deps, { userId, connectionId, context: '답장 확인' });
    expect(await source.list({ box: 'all', thread, limit: 10 })).toEqual([]);
    expect(s!.nextAt!.toISOString()).toBe('2026-12-24T00:00:00.000Z');
    expect((await bubbles(userId)).at(-1)).toBe('「kim@example.org · 견적 문의」 답장을 12월 24일부터 확인할게요. 오면 알려 드려요.');
  });

  it('늘 카드이고, 카드의 값 그대로 한 번만 보낸다', async () => {
    const userId = await connected();
    await say(userId, NEW, ASK);
    const [action] = await sends(userId);
    expect(await sendCards(userId)).toMatchObject([{ status: 'open', account: `${userId}@example.com`, to: ['kim@example.org'], subject: '회의 자료', content: '자료를 보냅니다.' }]);
    expect(await outbox(userId)).toEqual([]);

    await approve(userId, action!.id);
    await run(userId, action!.id);
    const sent = await outbox(userId);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.draft).toBe(false);
    expect(head(sent[0]!.raw, 'To')).toBe('kim@example.org');
    expect(textOf(sent[0]!.raw)).toBe('자료를 보냅니다.');
    expect(await cardOf(userId, action!.id)).toMatchObject({ status: 'done', statusText: SENT_TEXT });
  });

  it('위험 판정 파일은 붙이지 않는다', async () => {
    const userId = await connected();
    const [bad] = await e.t.db.insert(artifacts).values({ userId, name: '계산서.pdf', mime: 'application/pdf', size: 3, objectKey: `k/${userId}`, scan: 'flagged' }).returning();
    await say(userId, { ...NEW, attachmentIds: [bad!.id] }, ASK);
    expect(await sends(userId)).toEqual([]);
  });

  it('사용자가 치지 않은 주소는 카드를 만들지 않는다', async () => {
    const userId = await connected();
    await say(userId, { ...NEW, to: ['other@example.net'] }, ASK);
    expect(await sends(userId)).toEqual([]);
  });

  it('참조가 다르면 다른 카드이고, 빈 배열로 고치면 참조를 뺀다', async () => {
    const userId = await connected();
    const ask = 'kim@example.org 에게 lee@example.org 참조로 회의 자료 메일 보내 줘';
    await say(userId, { ...NEW, cc: ['lee@example.org'] }, ask);
    await say(userId, NEW, ask);
    await say(userId, NEW, ask);
    const [first, second, ...rest] = await sends(userId);
    expect(rest).toEqual([]);

    await say(userId, { kind: 'new', revisesCardId: first!.id, cc: [], subject: '참조 없이', quote: '참조 빼' }, '첫 카드에서 참조 빼 줘');
    const revised = (await sends(userId)).find((a) => a.id !== first!.id && a.id !== second!.id)!;
    const card = await cardOf(userId, revised.id);
    expect([card.cc ?? [], card.content]).toEqual([[], NEW.body]);
  });

  it('주소의 일부만 친 것은 친 주소가 아니다', async () => {
    const userId = await connected();
    await say(userId, NEW, 'xkim@example.org 에게 메일 보내 줘');
    expect(await sends(userId)).toEqual([]);
  });

  it('결과를 모르면 다시 보내지 않고, 받지 않은 것이 확실하면 다시 누를 수 있다', async () => {
    const userId = await connected();
    await say(userId, NEW, ASK);
    const [first] = await sends(userId);
    await failNext(503);
    await approve(userId, first!.id);
    expect(await cardOf(userId, first!.id)).toMatchObject({ status: 'expired', statusText: UNKNOWN_TEXT });
    await run(userId, first!.id);
    await sendMailFeature.sweep!(deps);
    expect(await outbox(userId)).toEqual([]);

    await say(userId, { ...NEW, subject: '둘째' }, ASK);
    const second = (await sends(userId)).find((a) => a.id !== first!.id)!;
    await failNext(400);
    await approve(userId, second.id);
    expect(await cardOf(userId, second.id)).toMatchObject({ status: 'failed', approveLabel: '다시 보내기' });
    await approve(userId, second.id);
    expect(await outbox(userId)).toHaveLength(1);
  });

  it('부른 뒤 job 이 끊긴 것은 보냈는지 모른다로 닫는다', async () => {
    const userId = await connected();
    await say(userId, NEW, ASK);
    const [a] = await sends(userId);
    await e.t.db.update(pendingActions).set({ state: 'approved', payload: { ...(a!.payload as object), sentAt: new Date(clock.getTime() - 600_000).toISOString() } }).where(eq(pendingActions.id, a!.id));
    await run(userId, a!.id);
    expect(await outbox(userId)).toEqual([]);
    expect(await cardOf(userId, a!.id)).toMatchObject({ status: 'expired', statusText: UNKNOWN_TEXT });
  });

  it('답장은 원래 메일의 보낸 사람에게 같은 대화로, 전달은 첨부를 붙여 간다', async () => {
    const userId = await connected();
    await say(userId, { kind: 'reply', from: '김하늘', body: '좋아요.', to: ['evil@example.net'], quote: '답장해' }, '김하늘 메일에 좋다고 답장해 줘');
    const [reply] = await sends(userId);
    await approve(userId, reply!.id);
    await say(userId, { kind: 'forward', from: '김하늘', to: ['lee@example.org'], quote: '전달해' }, '김하늘 메일 lee@example.org 로 전달해 줘');
    const forward = (await sends(userId)).find((a) => a.id !== reply!.id)!;
    expect((await cardOf(userId, forward.id)).attachments.map((a) => a.name)).toEqual(['회의안건.txt']);
    await approve(userId, forward.id);
    const [first, second] = await outbox(userId);
    expect([head(first!.raw, 'To'), first!.threadId]).toEqual(['haneul@example.com', 't-m1']);
    expect([head(second!.raw, 'To'), second!.threadId]).toEqual(['lee@example.org', null]);
    expect(second!.raw).toContain("filename*=UTF-8''%ED%9A%8C");
    expect((await cardOf(userId, forward.id)).content).toContain('---------- Forwarded message ----------');
  });

  it('원래 메일을 보고 쓰거나 고치는 것은 읽는 모델이 쓰고, 앞 카드는 닫는다. 초안 저장은 보내지 않는다', async () => {
    const userId = await connected();
    await say(userId, { kind: 'reply', from: '김하늘', body: '수요일 좋다고', draftFromOriginal: true, quote: '답장해' }, '김하늘 메일에 수요일 좋다고 답장해 줘');
    const [first] = await sends(userId);
    expect((await cardOf(userId, first!.id)).content).toBe('고친 본문');
    await say(userId, { kind: 'reply', revisesCardId: first!.id, body: '더 정중하게', quote: '더 정중하게' }, '더 정중하게 고쳐 줘');
    const after = await sends(userId);
    expect(after.map((a) => a.state).sort()).toEqual(['dismissed', 'open']);

    await say(userId, { kind: 'reply', from: '김하늘', body: '좋아요.', draft: true, quote: '임시보관에' }, '김하늘 메일 답장을 임시보관에 저장해 줘');
    expect((await outbox(userId)).map((m) => m.draft)).toEqual([true]);
    expect(await sends(userId)).toHaveLength(2);
  });

  it('주소가 없으면 못 한다고 알리고, 하루 30통을 넘기지 않는다', async () => {
    const userId = await connected();
    await say(userId, { ...NEW, to: [] }, ASK);
    expect((await bubbles(userId)).at(-1)).toBe(NO_ADDRESS_TEXT);

    await say(userId, NEW, ASK);
    const [a] = await sends(userId);
    await e.t.db.insert(pendingActions).values(Array.from({ length: 30 }, () => ({ userId, kind: 'mail_send' as const, state: 'done' as const, payload: { sentAt: clock.toISOString() } })));
    await approve(userId, a!.id);
    expect(await cardOf(userId, a!.id)).toMatchObject({ status: 'failed', statusText: SEND_LIMIT_TEXT });
    expect(await outbox(userId)).toEqual([]);
    await say(userId, { ...NEW, subject: '하나 더' }, ASK);
    expect((await bubbles(userId)).at(-1)).toBe(SEND_LIMIT_TEXT);
  });

  it('읽기만 허락한 연결에는 다시 동의를 받는다', async () => {
    const userId = await connected('mail_read');
    await say(userId, NEW, ASK);
    expect((await actions(userId)).map((a) => a.kind)).toEqual(['connect']);
    expect((await e.t.db.select().from(cards).where(eq(cards.userId, userId))).map((c) => (c.state as { title?: string }).title)).toContain(NO_PERMISSION_CARD.title);
  });

  it('전체 답장은 내 주소를 빼고, 회신 주소가 다르면 알린다', () => {
    const got = replyFields('reply_all', { from: 'A <a@example.com>', replyTo: 'r@example.com', to: '"나, 본인" <me@example.com>, b@example.com', cc: 'c@example.com', subject: 'Re: 안건', messageId: '', references: '', threadKey: 't' }, ['me@example.com']);
    expect(got).toEqual({ to: ['r@example.com'], cc: ['b@example.com', 'c@example.com'], subject: 'Re: 안건', otherReplyTo: true });
  });
});
