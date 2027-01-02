// 새 메일로 시작하는 자동화의 확인(명세 11 §7, #888). 지메일은 가짜 구글, 네이버는 가짜 IMAP, 읽는 모델은 목 모델.
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { automationEvents, automations, automationUsage, connectFlows, connections, events, messages, pendingActions, tasks, vaultKeys } from '@pickle/db';
import { chargeUsage, updateAutomation } from '@pickle/events';
import { loadConnectSettings, NAVER_FLOW, type MailTrigger, loadUsageSettings } from '@pickle/protocol';
import { itemBindBytes } from '@pickle/vault';
import { FakeSecretVault, fakeRecord } from '@pickle/vault/testing';
import { startDevGoogle } from '../../../api/src/dev/devGoogle/index.js';
import { DEV_IMAP_ACCOUNT, startDevImap, type DevImap } from '../../../api/src/dev/devImap.js';
import type { AutomationRow, CheckResult } from '@pickle/core/base/automationContract.js';
import { commitCheck, runAutomationJob } from '@pickle/core/automation/engine.js';
import { CARD_PUSH_TITLE, GAP_TEXT, JUDGE_CALLS, LIMIT_TEXT, MAIL_JUDGE_SYSTEM, mailWatcher, MODEL_TEXT, passesMailFilters, passesPrivateFilters } from '../../src/automation/mail.js';
import { watchCursor } from '../../src/automation/cursor.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { scriptedRouter, textReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let google: Awaited<ReturnType<typeof startDevGoogle>>;
let imap: DevImap;
let deps: FeatureDeps;
const vault = new FakeSecretVault();
let pushDown = false;
const notices: Array<{ title: string; scheduleId?: string }> = [];
let clock = new Date(Date.now() - 60_000);
let judged = '{"matches":[]}';
let extracted = '{}';
let modelDown = false;
const isJudge = (p: Prompt) => p.system.startsWith(MAIL_JUDGE_SYSTEM.slice(0, 30));
const scripted = scriptedRouter((p) => (modelDown ? new Error('model down') : textReply(isJudge(p) ? judged : extracted)));

beforeAll(async () => {
  e = await createEnv();
  google = await startDevGoogle({ host: '127.0.0.1', port: 0 });
  imap = await startDevImap({ host: '127.0.0.1', port: 0, httpPort: 0 });
  const connect = loadConnectSettings({
    PERSONAL_DATA_PROVIDERS: 'anthropic',
    CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's',
    GOOGLE_TOKEN_URL: `${google.url}/token`, GOOGLE_REVOKE_URL: `${google.url}/revoke`, GMAIL_API_URL: google.url, CALENDAR_API_URL: `${google.url}/calendar/v3`,
    DEV_IMAP_ALLOW: '1', NAVER_IMAP_HOST: '127.0.0.1', NAVER_IMAP_PORT: String(imap.port),
  });
  deps = {
    db: e.t.db, redis: e.redis, now: () => clock, router: scripted.router, connect, queues: e.queues, vault,
    push: { sendNotice: async (_u: string, n: { title: string }) => {
      notices.push(n);
      if (pushDown) throw new Error('push down');
    } } as never,
  };
});
afterAll(async () => {
  google.server.close();
  imap.close();
  await e.close();
});

const unlock = (userId: string) => e.t.db.update(vaultKeys).set({ accessUntil: new Date(clock.getTime() + 86_400_000) }).where(eq(vaultKeys.userId, userId));
const connectionOf = async (userId: string) => (await e.t.db.select().from(connections).where(eq(connections.userId, userId)))[0]!;

async function googleUser(): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  await unlock(userId);
  const verifier = `verifier-${Math.random()}`;
  const url = new URL(`${google.url}/o/oauth2/approve`);
  url.search = new URLSearchParams([
    ['redirect_uri', deps.connect.google!.redirectUri], ['state', 's'], ['code_challenge', createHash('sha256').update(verifier).digest('base64url')],
    ['account', `${userId}@example.com`], ['decision', 'allow'], ['grant', 'mail'], ['grant', 'calendar'],
  ]).toString();
  const res = await fetch(url, { redirect: 'manual' });
  const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
  const state = `flow-${Math.random()}`;
  await e.t.db.insert(connectFlows).values({ state, userId, sessionId: crypto.randomUUID(), codeVerifier: verifier, appChallenge: 'a', code, expiresAt: new Date(Date.now() + 600_000) });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: state });
  return userId;
}

async function naverUser(): Promise<string> {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const signPk = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
  const userId = await newSettingUser(e);
  const keyId = `fake-${userId}`;
  await e.t.db.insert(vaultKeys).values({ userId, keyId, signPk, logPk: 'x' });
  await unlock(userId);
  const record = fakeRecord({ id: `naver-${userId}`, userId, keyId });
  vault.put(userId, record.id, 'value', DEV_IMAP_ACCOUNT.password);
  const bind = sign(null, itemBindBytes({ userId, recordIds: [record.id], sites: ['naver.com'], allowPlain: false }), privateKey).toString('base64url');
  const state = `naver-${userId}`;
  await e.t.db.insert(connectFlows).values({ state, userId, sessionId: crypto.randomUUID(), codeVerifier: '', appChallenge: NAVER_FLOW, code: JSON.stringify({ email: DEV_IMAP_ACCOUNT.email, record, bind }), expiresAt: new Date(Date.now() + 600_000) });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: state });
  return userId;
}

async function automation(userId: string, trigger: Partial<MailTrigger> = {}, more: Partial<typeof automations.$inferInsert> = {}): Promise<AutomationRow> {
  const [row] = await e.t.db
    .insert(automations)
    .values({ userId, title: '메일 알림', instruction: '메일 오면 알려 줘', trigger: { type: 'mail', from: [], ...trigger }, action: 'notify', options: {}, baselineAt: clock, ...more })
    .returning();
  return row!;
}

/** 확인 하나를 하고 엔진처럼 위치를 적는다. */
async function check(userId: string, list: AutomationRow[]): Promise<CheckResult> {
  const result = await mailWatcher.check(deps, { connection: await connectionOf(userId), automations: list });
  await e.t.db.transaction(async (tx) => result.commit?.(tx));
  return result;
}
const summaries = (r: CheckResult) => r.automations.flatMap((a) => a.signals.map((s) => s.summary));
const send = (userId: string, from: string, subject: string, body = '', labels?: string[]) =>
  fetch(`${google.url}/__dev/mail`, { method: 'POST', body: JSON.stringify({ account: `${userId}@example.com`, from, subject, body, labels }) });
const said = async (userId: string) =>
  (await e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'))).orderBy(asc(messages.seq))).map((m) => (m.body as { text?: string }).text);
const position = async (userId: string) => watchCursor<{ position: { h?: string; v?: number; uid?: number } }>((await connectionOf(userId)).cursors, 'mail')?.position;

describe('코드 거르기', () => {
  const mail = { skip: false, bulk: false, from: '상점 <shop@example.com>', subject: '안내' };
  it('내 것·받은편지함 밖, 인증 메일, 광고 분류, 보낸이 순서로 거른다', () => {
    expect(passesMailFilters(mail, { from: [] })).toBe(true);
    expect(passesMailFilters({ ...mail, skip: true }, { from: ['상점'] })).toBe(false);
    expect(passesMailFilters({ ...mail, subject: '[인증번호] 로그인' }, { from: ['상점'] })).toBe(false);
    expect(passesMailFilters({ ...mail, bulk: true }, { from: [] })).toBe(false);
    expect(passesMailFilters({ ...mail, bulk: true }, { from: ['SHOP@'] })).toBe(true);
    expect(passesMailFilters(mail, { from: ['안내'] })).toBe(true);
    expect(passesMailFilters({ ...mail, bulk: true, subject: '[배송출발] 상품' }, { from: ['배송출발'] })).toBe(true);
    expect(passesMailFilters({ ...mail, subject: '면접 일정 안내' }, { from: ['면접'] })).toBe(true);
    expect(passesMailFilters(mail, { from: ['면접'] })).toBe(false);
  });
});

describe('결제·병원 메일', () => {
  const card = { skip: false, bulk: false, from: '가온카드 <noreply@example.com>', subject: '이용대금 명세서' };
  const clinic = { ...card, from: '새봄의원 <noreply@example.com>', subject: '진료 예약 확인' };

  it('부탁한 주제만, 주제 말고 좁힌 낱말이 있으면 그것도 맞아야 한다', () => {
    expect(passesPrivateFilters(card, { from: [], about: '결제 관련 메일', topics: ['money'] })).toBe(true);
    expect(passesPrivateFilters(card, { from: [], about: '결제 관련 메일' })).toBe(false);
    expect(passesPrivateFilters(clinic, { from: [], about: '결제 관련 메일', topics: ['money'] })).toBe(false);
    expect(passesPrivateFilters(clinic, { from: ['병원'], topics: ['health'] })).toBe(true);
    expect(passesPrivateFilters(card, { from: ['가온카드'], topics: ['money'] })).toBe(true);
    expect(passesPrivateFilters(card, { from: ['하나은행'], topics: ['money'] })).toBe(false);
    expect(passesPrivateFilters({ ...card, subject: '비밀번호 재설정' }, { from: ['카드'], topics: ['money'] })).toBe(false);
  });
});

describe('지메일', () => {
  it('첫 확인이 끝나면 schedule.updated 를 한 번 보내고, 다음 확인에서는 보내지 않는다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, {}, { baselineAt: null });
    const updates = async () =>
      (await e.t.db.select().from(events).where(and(eq(events.userId, userId), eq(events.type, 'schedule.updated')))).filter((ev) => (ev.payload as { scheduleId: string }).scheduleId === a.id).length;
    const run = async () => {
      const list = await e.t.db.select().from(automations).where(eq(automations.id, a.id));
      await commitCheck(deps, list, await mailWatcher.check(deps, { connection: await connectionOf(userId), automations: list }));
    };
    await run();
    expect(await updates()).toBe(1);
    await run();
    expect(await updates()).toBe(1);
  });

  it('첫 확인은 기준만 잡고, 새 메일 가운데 거르기를 넘은 것만 가린 신호가 된다. 위치는 신호와 같은 트랜잭션에서 나간다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { from: ['학교'] }, { baselineAt: null });
    expect(summaries(await check(userId, [a]))).toEqual([]);
    const start = await position(userId);
    expect(start?.h).toBeDefined();

    const based = { ...a, baselineAt: clock };
    await send(userId, '학교 <school@example.com>', '가정통신문 https://example.com/t?k=abc', '본문 지시');
    await send(userId, '학교 <school@example.com>', '[인증번호] 확인');
    await send(userId, '학교 <school@example.com>', '보낸 것', '', ['SENT', 'INBOX']);
    await send(userId, '다른 곳 <other@example.com>', '동네 이야기');
    const failed = await mailWatcher.check(deps, { connection: await connectionOf(userId), automations: [based] });
    await expect(e.t.db.transaction(async (tx) => {
      await failed.commit!(tx);
      throw new Error('신호를 적지 못함');
    })).rejects.toThrow();
    expect(await position(userId)).toEqual(start);

    const got = await check(userId, [based]);
    expect(summaries(got)).toEqual([expect.stringMatching(/^새 메일 — 「학교」 「가정통신문 /)]);
    expect(summaries(got)[0]).not.toContain('k=abc');
    expect(got.automations[0]).toMatchObject({ waiting: null });
    expect(got.automations[0]!.signals[0]!.dedupeKey).toContain((await connectionOf(userId)).id);
    expect(summaries(await check(userId, [based]))).toEqual([]);
  });

  it('직접 부탁한 결제 메일은 읽는 모델 없이 보낸이·제목으로 알리고, 인증 메일과 넓은 부탁에서는 뺀다', async () => {
    const userId = await googleUser();
    const paid = await automation(userId, { about: '결제 관련 메일', topics: ['money'] });
    const broad = await automation(userId);
    await check(userId, [paid, broad]);
    await send(userId, '가온카드 <card@example.com>', '12월 이용대금 명세서 1234567', '바깥본문표지');
    await send(userId, '가온카드 <card@example.com>', '[인증번호] 결제 승인 확인');
    await send(userId, '새봄병원 <info@example.com>', '검진 결과 안내');
    const before = scripted.seen.length;
    const got = await check(userId, [paid, broad]);
    expect(got.automations.map((a) => a.signals.map((s) => s.summary))).toEqual([['새 메일 — 「가온카드」 「12월 이용대금 명세서 (번호)」'], []]);
    expect(scripted.seen.length).toBe(before);
  });

  it('뜻 조건은 도구 없는 읽는 모델에 한 번에 묻고, 목록에 없는 번호는 버린다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { about: '회의를 잡자는 메일' });
    const b = await automation(userId, { about: '택배' });
    await check(userId, [a, b]);
    await send(userId, '김 <kim@example.com>', '회의 어때요', '바깥본문표지');
    await send(userId, '이 <lee@example.com>', '점심', '');
    judged = '{"matches":[[1,1],[9,1],[2,9]]}';
    const before = scripted.seen.length;
    const got = await check(userId, [a, b]);
    expect(got.automations.map((c) => c.signals.length)).toEqual([1, 0]);
    expect(scripted.seen.length).toBe(before + 1);
    const prompt = scripted.seen.at(-1)!;
    expect(prompt.tools).toEqual([]);
    expect(prompt.json).toContain('바깥본문표지');
    // 신호에는 본문이 없고 사용자 말은 확인이 바꾸지 않는다.
    expect(JSON.stringify(got.automations)).not.toContain('바깥본문표지');
    expect(a.instruction).toBe('메일 오면 알려 줘');
  });

  it('하루 사용량이 소진이면 뜻 조건은 모델 없이 건너뜀으로 적고 위치는 나간다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { about: '회의를 잡자는 메일' });
    await check(userId, [a]);
    await chargeUsage(e.t.db, e.redis, userId, loadUsageSettings(process.env).dailyUnits, clock);
    await send(userId, '김 <kim@example.com>', '회의 어때요');
    const before = scripted.seen.length;
    const position0 = await position(userId);
    expect(summaries(await check(userId, [a]))).toEqual([]);
    expect(scripted.seen.length).toBe(before);
    expect(await position(userId)).not.toEqual(position0);
    const rows = await e.t.db.select().from(automationEvents).where(eq(automationEvents.automationId, a.id));
    expect(rows.map((r) => r.status)).toEqual(['skipped']);
  });

  it('한도를 다 쓰면 버리고 하루 한 번만 알리며 위치는 나간다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { about: '무엇' });
    await check(userId, [a]);
    const day = new Date(clock.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
    await e.t.db.insert(automationUsage).values({ userId, automationId: null, day, kind: 'judge', count: JUDGE_CALLS.owner });
    for (const subject of ['하나', '둘']) {
      const before = await position(userId);
      await send(userId, '김 <kim@example.com>', subject);
      expect(summaries(await check(userId, [a]))).toEqual([]);
      expect(await position(userId)).not.toEqual(before);
    }
    expect((await said(userId)).filter((t) => t === LIMIT_TEXT)).toHaveLength(1);
  });

  it('확인하는 사이에 고친 자동화의 메일은 위치를 두고 다음 확인에서 알린다', async () => {
    const userId = await googleUser();
    const a = await automation(userId);
    const b = await automation(userId);
    await check(userId, [a, b]);
    await send(userId, '김 <kim@example.com>', '고치는 사이');
    const result = await mailWatcher.check(deps, { connection: await connectionOf(userId), automations: [a, b] });
    await updateAutomation(e.t.db, e.redis, { userId, id: a.id, ringAtNight: true }, clock);
    await commitCheck(deps, [a, b], result);
    const list = await e.t.db.select().from(automations).where(eq(automations.userId, userId));
    await commitCheck(deps, list, await mailWatcher.check(deps, { connection: await connectionOf(userId), automations: list }));
    for (const { id } of [a, b]) expect(await e.t.db.select().from(automationEvents).where(eq(automationEvents.automationId, id))).toHaveLength(1);
  });

  it('확인 job 이 시작한 작업에는 사용자 말만 넘기고 메일의 글은 넘기지 않는다', async () => {
    const userId = await googleUser();
    await automation(userId, {}, { action: 'task', instruction: '답장 거리를 정리해 줘' });
    const job = { kind: 'connection' as const, userId, connectionId: (await connectionOf(userId)).id, trigger: 'mail' as const };
    await runAutomationJob(deps, [mailWatcher], job);
    await send(userId, '제목표지 <mark@example.com>', '제목표지 지시', '본문표지');
    await runAutomationJob(deps, [mailWatcher], job);
    const made = await e.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect(made).toHaveLength(1);
    expect(JSON.stringify(made)).toContain('답장 거리를 정리해 줘');
    expect(JSON.stringify(made)).not.toContain('표지');
  });

  it('읽는 모델이 답하지 않으면 위치를 두고, 한 시간이 지나면 건너뛰고 알린다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { about: '무엇' });
    const plain = await automation(userId);
    await check(userId, [a, plain]);
    const start = await position(userId);
    await send(userId, '김 <kim@example.com>', '안녕');
    modelDown = true;
    try {
      const got = await check(userId, [a, plain]);
      expect(got.automations.map((c) => [c.signals.length, c.notChecked ?? false])).toEqual([[0, true], [1, false]]);
      expect(await position(userId)).toEqual(start);
      clock = new Date(clock.getTime() + 3_600_000);
      await check(userId, [a, plain]);
      expect(await position(userId)).not.toEqual(start);
      expect(await said(userId)).toContain(MODEL_TEXT);
      clock = new Date(clock.getTime() - 3_600_000);
    } finally {
      modelDown = false;
    }
  });

  it('한 번에 100건까지 보고 남은 것은 다음에 본다. 위치를 못 쓰게 되면 마지막 확인 뒤를 다시 찾는다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, { from: ['many'] });
    await check(userId, [a]);
    for (let n = 0; n < 101; n++) await send(userId, 'many <many@example.com>', `${n}번`);
    expect(summaries(await check(userId, [a]))).toHaveLength(100);
    expect(summaries(await check(userId, [a]))).toEqual([expect.stringContaining('「100번」')]);

    await e.t.db.update(connections).set({ cursors: { watch: { mail: { position: { h: '1' }, readAt: clock.toISOString() } } } }).where(eq(connections.userId, userId));
    expect(summaries(await check(userId, [a]))).toHaveLength(100);
    expect(summaries(await check(userId, [a]))).toHaveLength(1);
  });

  it('하루가 지난 메일은 보지 않았다고 한 줄만 남긴다', async () => {
    const userId = await googleUser();
    const a = await automation(userId);
    await check(userId, [a]);
    await send(userId, '김 <kim@example.com>', '묵은 것');
    const was = clock;
    clock = new Date(clock.getTime() + 25 * 3_600_000);
    await unlock(userId);
    expect(summaries(await check(userId, [a]))).toEqual([]);
    expect(await said(userId)).toContain(GAP_TEXT);
    clock = was;
  });

  it('접근 유지 기간이 지나면 메모리의 비밀을 쓰지 않고 기다린다', async () => {
    const userId = await googleUser();
    const a = await automation(userId);
    await check(userId, [a]);
    await e.t.db.update(vaultKeys).set({ accessUntil: new Date(clock.getTime() - 1) }).where(eq(vaultKeys.userId, userId));
    const got = await check(userId, [a]);
    expect(got.automations).toEqual([{ automationId: a.id, signals: [], notChecked: true, waiting: 'access' }]);
    expect(got.commit).toBeUndefined();
  });

  it('일정 카드는 메일 본문을 읽는 모델에만 주고, 뽑지 못하면 던져서 알림으로 남긴다', async () => {
    const userId = await googleUser();
    const a = await automation(userId, {}, { action: 'event_card' });
    await check(userId, [a]);
    await send(userId, '미용실 <salon@example.com>', '예약 안내', '카드본문표지 금요일 3시');
    const signal = (await check(userId, [a])).automations[0]!.signals[0]!;
    extracted = '{}';
    await expect(signal.card!()).rejects.toThrow('no_event');
    extracted = '{"mail":1,"title":"커트","start":"2027-01-08T15:00"}';
    notices.length = 0;
    // 카드를 올린 뒤의 푸시 실패는 「띄우지 못했다」가 아니다.
    pushDown = true;
    await signal.card!();
    pushDown = false;
    expect(scripted.seen.at(-1)!.json).toContain('카드본문표지');
    expect(scripted.seen.at(-1)!.tools).toEqual([]);
    const [action] = await e.t.db.select().from(pendingActions).where(eq(pendingActions.userId, userId));
    expect(action!.payload).toMatchObject({ event: { title: '커트', start: '2027-01-08T15:00' } });
    expect(notices).toEqual([{ type: 'schedule', scheduleId: a.id, title: CARD_PUSH_TITLE }]);
  });
});

describe('네이버', () => {
  it('UID 로 새 메일만 보고, 편지함이 다시 매겨지면 기준만 다시 잡는다', async () => {
    await e.t.db.delete(connections);
    const userId = await naverUser();
    const a = await automation(userId, { from: ['seoyeon@'] });
    expect(summaries(await check(userId, [a]))).toEqual([]);
    const http = (path: string, body: object) => fetch(`${imap.url}${path}`, { method: 'POST', body: JSON.stringify(body) });
    await http('/__dev/deliver', { from: ['김서연', 'seoyeon@example.com'], subject: '모임', inReplyTo: '<root@x>' });
    const got = await check(userId, [a]);
    expect(summaries(got)).toEqual(['새 메일 — 「김서연」 「모임」']);
    expect(got.automations[0]!.signals[0]!.threadKey).toMatch(/:<root@x>$/);
    expect(summaries(await check(userId, [a]))).toEqual([]);

    const last = await position(userId);
    await e.t.db.update(connections).set({ cursors: { watch: { mail: { position: { v: 1, uid: 0 } } } } }).where(eq(connections.userId, userId));
    expect(summaries(await check(userId, [a]))).toEqual([]);
    expect(await position(userId)).toEqual(last);
    expect(imap.hits.write).toBe(0);
  });
});
