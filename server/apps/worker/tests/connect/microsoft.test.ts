// Microsoft 연결(명세 21 §16.34). Microsoft 는 가짜 서버만 쓴다.
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, connectFlows, connections, pendingActions, vaultKeys, messages } from '@pickle/db';
import { availableProviders, loadConnectSettings } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { insertCard } from '@pickle/events';
import { linkFeature } from '@pickle/core/automation/link.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { devMail, devOutlook, startDevMicrosoft } from '../../../api/src/dev/devMicrosoft.js';
import { watchSecret } from '../../src/automation/secrets.js';
import { addEventFeature } from '../../src/connect/addEvent.js';
import { changeMailFeature } from '../../src/connect/changeMail.js';
import { calendarConnection, calendarConnections, openWriter } from '../../src/connect/calendarRun.js';
import { outlookCalendarWatch, outlookMailWatch, recurrenceOf, ruleOf } from '../../src/connect/outlook.js';
import { mailConnections, openCalendarSource, openMailSink, openMailSource } from '../../src/connect/sources.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let fake: Awaited<ReturnType<typeof startDevMicrosoft>>;
let deps: FeatureDeps;

beforeAll(async () => {
  e = await createEnv();
  fake = await startDevMicrosoft({ host: '127.0.0.1', port: 0 });
  const connect = loadConnectSettings({
    CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', MICROSOFT_CLIENT_ID: 'c', MICROSOFT_CLIENT_SECRET: 's',
    MICROSOFT_AUTH_URL: `${fake.url}/authorize`, MICROSOFT_TOKEN_URL: `${fake.url}/token`, GRAPH_API_URL: `${fake.url}/v1.0`,
  });
  deps = { db: e.t.db, redis: e.redis, now: () => new Date(), router: undefined as never, connect, queues: e.queues, vault: new FakeSecretVault(), push: { sendNotice: async () => {} } as never };
});
afterAll(async () => {
  fake.server.close();
  await e.close();
});

async function connected() {
  const userId = await newSettingUser(e);
  const account = `${userId}@outlook.example`;
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x', accessUntil: new Date(Date.now() + 3_600_000) });
  const verifier = `verifier-${Math.random()}`;
  const url = new URL(`${fake.url}/approve`);
  url.search = new URLSearchParams({ redirect_uri: deps.connect.microsoft!.redirectUri, state: 's', code_challenge: createHash('sha256').update(verifier).digest('base64url'), account, decision: 'allow' }).toString();
  const res = await fetch(url, { redirect: 'manual' });
  const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
  const state = `flow-${Math.random()}`;
  await e.t.db.insert(connectFlows).values({ state, userId, provider: 'microsoft', sessionId: crypto.randomUUID(), connectionId: null, codeVerifier: verifier, appChallenge: 'a', code, expiresAt: new Date(Date.now() + 600_000) });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: state });
  const [row] = await e.t.db.select().from(connections).where(eq(connections.userId, userId));
  return { userId, account, row: row!, o: { userId, connectionId: row!.id, context: '시험' } };
}

/** 「되돌리기」 카드를 눌렀을 때 카드에 남는 답. */
async function undone(userId: string, kind: 'calendar_add' | 'mail_change', payload: object): Promise<string | null> {
  const [action] = await e.t.db.insert(pendingActions).values({ userId, kind, payload: { ...payload, undo: true }, state: 'approved', expiresAt: new Date(Date.now() + 600_000) }).returning();
  const state = { actionId: action!.id, version: 0, status: 'open', statusText: null, approveLabel: '되돌리기' };
  await e.t.db.transaction((tx) => insertCard(tx, { userId, actionId: action!.id, bundleRef: kind === 'mail_change' ? 'mail-change-card@1' : 'calendar-add-card@1', state: state as never }));
  const run = kind === 'mail_change' ? changeMailFeature : addEventFeature;
  await run.connectJobs![kind]!(deps, { kind, userId, actionId: action!.id } as never);
  const [card] = await e.t.db.select().from(cards).where(eq(cards.actionId, action!.id));
  return (card!.state as { statusText: string | null }).statusText;
}

describe('Microsoft 연결', () => {
  it('연결을 저장한 뒤 첫 읽기를 줄에 세우지 못해도 연결하지 못했다고 하지 않는다', async () => {
    const queues = deps.queues;
    deps = { ...deps, queues: { ...queues, sync: { add: async () => { throw new Error('queue'); } } } as never };
    try {
      const { userId, row } = await connected();
      expect(row.status).toBe('connected');
      const said = await e.t.db.select().from(messages).where(eq(messages.userId, userId));
      expect(JSON.stringify(said.map((m) => m.body))).not.toContain('연결을 마치지 못했어요');
    } finally {
      deps = { ...deps, queues };
    }
  });

  it('원래와 다르게 되돌린 것은 답에 말하고, 남지 않은 메일은 되돌렸다고 하지 않는다', async () => {
    const { userId, row, o } = await connected();
    const sink = await openMailSink(deps, o);
    const mail = (ids: string[]) => ({ connectionId: row.id, action: 'untrash', label: null, items: ids.map((id, n) => ({ key: `0-${n}`, id, from: '', subject: '', when: '' })) });
    await sink.change(['m1'], 'trash', null);
    expect(await undone(userId, 'mail_change', mail(['m1']))).toBe('받은 편지함으로 옮겨 되돌렸어요');
    await sink.change(['m1'], 'trash', null);
    expect(await undone(userId, 'mail_change', { ...mail(['m1']), inbox: ['m1'] })).toBe('되돌렸어요');
    expect(await undone(userId, 'mail_change', mail(['gone']))).toBe('되돌리지 못했어요');

    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const at = (time: string) => ({ dateTime: `${day}T${time}:00`, timeZone: 'Asia/Seoul' });
    const google = { op: 'insert', eventId: 'b'.repeat(32), body: { summary: '점심', start: at('12:00'), end: at('13:00') }, notify: false };
    const event = { title: '점심', start: `${day}T12:00`, end: `${day}T13:00`, allDay: false };
    expect(await undone(userId, 'calendar_add', { connectionId: row.id, google, event, timeZone: 'Asia/Seoul', sender: null })).toBe('일정을 새로 만들어 되돌렸어요');
  });


  it('설정이 없으면 목록에 없고, 연결하면 메일과 캘린더가 켜진다', async () => {
    expect(availableProviders(loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test' }))).toEqual(['naver']);
    const { userId, account, row } = await connected();
    expect(row).toMatchObject({ provider: 'microsoft', accountEmail: account, status: 'connected', mailOn: true, calendarOn: true, granted: { mail: true, mailWrite: true, calendar: true } });
    expect(await mailConnections(deps, userId)).toMatchObject([{ id: row.id, canWrite: true }]);
    expect(await calendarConnections(deps, userId)).toMatchObject([{ id: row.id, name: 'Outlook 캘린더' }]);
    expect(await calendarConnection(deps, userId, account)).toBe(row.id);
  });

  it('메일을 읽고 찾고, 보관과 휴지통은 옮기기만 한다', async () => {
    const { account, o } = await connected();
    const box = devOutlook(account);
    box.mails.push(devMail({ id: 'old', subject: '지난 청구서', body: '12월 청구서', receivedDateTime: '2020-01-01T00:00:00Z' }), devMail({ id: 'ad', subject: '할인', inferenceClassification: 'other' }));
    const source = await openMailSource(deps, o);
    expect(await source.list({ box: 'inbox', limit: 10, excludeBulk: true })).toEqual(['m1', 'old']);
    expect(await source.list({ box: 'all', text: '청구서', limit: 10 })).toEqual(['old']);
    expect(await source.message('m1')).toMatchObject({ from: '김하늘 <sky@example.com>', subject: '회의 일정', body: '금요일 3시에 만나요.', fromMe: false });
    const { cursor } = await source.changes(null, 10);
    box.mails.push(devMail({ id: 'new', subject: '새 소식', receivedDateTime: new Date(Date.now() + 5_000).toISOString() }));
    const next = await source.changes(cursor, 10);
    expect(next.ids).toEqual(['new']);
    expect((await source.changes(next.cursor, 10)).ids).toEqual([]);

    const sink = await openMailSink(deps, o);
    expect(await sink.change(['m1', 'gone'], 'archive', null)).toEqual({ changed: ['m1'], inbox: ['m1'] });
    expect(await sink.change(['m1'], 'trash', null)).toMatchObject({ changed: ['m1'], inbox: [] });
    expect(await source.list({ box: 'trash', limit: 10 })).toEqual(['m1']);
    expect(await source.list({ box: 'all', limit: 10 })).not.toContain('m1');
    expect(await sink.change(['m1'], 'untrash', null)).toMatchObject({ changed: ['m1'], inbox: [] });
    expect(await sink.change(['m1'], 'label_add', '업무')).toEqual({ changed: ['m1'], inbox: ['m1'] });
    expect(box.categories.map((c) => c.displayName)).toEqual(['업무']);
    await sink.change(['m1'], 'star', null);
    expect(box.mails.find((m) => m.id === 'm1')).toMatchObject({ folder: 'inbox', categories: ['업무'], flag: { flagStatus: 'flagged' } });
  });

  it('작은 메일은 MIME 으로, 큰 첨부는 나눠 올려 보낸다', async () => {
    const { account, o } = await connected();
    const box = devOutlook(account);
    const sink = await openMailSink(deps, o);
    const mail = { from: account, to: ['sky@example.com'], cc: [], bcc: [], subject: '안녕', body: '본문', attachments: [] };
    await sink.send(mail);
    expect(box.sent[0]).toContain('To: sky@example.com');
    const data = new Uint8Array(3_500_000).fill(7);
    await sink.send({ ...mail, subject: '큰 파일', attachments: [{ name: 'a.bin', mime: 'application/octet-stream', data }] });
    const made = box.mails.find((m) => m.subject === '큰 파일')!;
    expect(made.folder).toBe('sentitems');
    expect(Buffer.from(made.attachments![0]!.data).equals(Buffer.from(data))).toBe(true);
  });

  it('휴지통에서 되돌리면 원래 있던 폴더로 간다', async () => {
    const { userId, account, row } = await connected();
    const box = devOutlook(account);
    box.mails.push(devMail({ id: 'sent1', subject: '보낸 것', body: '보냈어요', folder: 'sentitems' }));
    const sink = await openMailSink(deps, { userId, connectionId: row.id, context: '시험' });
    const got = await sink.change(['sent1'], 'trash', null);
    await sink.change(['sent1'], 'untrash', null, got.from);
    expect(box.mails.find((m) => m.id === 'sent1')!.folder).toBe('sentitems');
  });

  it('새 메일 확인은 위치 뒤의 것만 돌려준다', async () => {
    const { account, row } = await connected();
    const secret = await watchSecret(deps, row);
    if (secret.provider === 'naver') throw new Error('provider');
    const watch = outlookMailWatch(deps.connect.microsoft!.graphUrl, secret.call);
    const { position } = await watch.read(null, { since: new Date(), max: 10 });
    devOutlook(account).mails.push(devMail({ id: 'w1', subject: '도착', body: '왔어요', receivedDateTime: new Date(Date.now() + 5_000).toISOString() }));
    const got = await watch.read(position, { since: new Date(), max: 10 });
    expect(got.mails.map((m) => m.id)).toEqual(['w1']);
    expect(await got.mails[0]!.body()).toBe('왔어요');
    expect((await watch.read(got.position, { since: new Date(), max: 10 })).mails).toEqual([]);
  });

  it('일정을 넣고 고치고 지우며, 지운 것을 되돌리면 다시 만든다', async () => {
    const { userId, account, row, o } = await connected();
    const writer = await openWriter(deps, userId, row.id, '시험');
    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const at = (time: string) => ({ dateTime: `${day}T${time}:00`, timeZone: 'Asia/Seoul' });
    const secret = await watchSecret(deps, row);
    if (secret.provider === 'naver') throw new Error('provider');
    const watch = outlookCalendarWatch(deps.connect.microsoft!.graphUrl, secret.call, 'Asia/Seoul');
    const baseline = await watch.changes(null);

    const undo = await writer.apply({ op: 'insert', eventId: 'a'.repeat(32), body: { summary: '점심', start: at('12:00'), end: at('13:00') }, notify: false });
    expect(undo).toMatchObject({ op: 'remove' });
    const source = await openCalendarSource(deps, o);
    const range = { from: new Date(Date.now()), to: new Date(Date.now() + 10 * 86_400_000), limit: 10, timeZone: 'Asia/Seoul' };
    const [event] = await source.list(range);
    expect(event).toMatchObject({ title: '점심', start: new Date(`${day}T12:00:00+09:00`), allDay: false });
    const changed = await watch.changes(baseline.token);
    expect(changed.events).toMatchObject([{ title: '점심', origin: 'a'.repeat(32), cancelled: false }]);

    const back = await writer.apply({ op: 'patch', eventId: event!.id, body: { summary: '저녁' }, back: { summary: '점심' }, notify: false });
    expect(devOutlook(account).events[0]!.subject).toBe('저녁');
    await writer.apply(back!);
    expect(devOutlook(account).events[0]!.subject).toBe('점심');
    await expect(writer.apply({ op: 'patch', eventId: event!.id, body: { summary: 'x' }, back: null, etag: 'W/"0"', notify: false })).rejects.toThrow();

    const restore = await writer.apply({ op: 'remove', eventId: event!.id, notify: false });
    expect(await source.list(range)).toEqual([]);
    expect(await watch.get(event!.id)).toBeNull();
    await writer.apply(restore!);
    expect(await source.list(range)).toMatchObject([{ title: '점심', start: new Date(`${day}T12:00:00+09:00`) }]);
  });

  it('답을 잃고 다시 해도, 이미 된 일은 남이 바꿨다고 하지 않는다', async () => {
    const { userId, account, row } = await connected();
    const writer = await openWriter(deps, userId, row.id, '시험');
    const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const at = (time: string) => ({ dateTime: `${day}T${time}:00`, timeZone: 'Asia/Seoul' });
    await writer.apply({ op: 'insert', eventId: 'b'.repeat(32), body: { summary: '점심', start: at('12:00'), end: at('13:00') }, notify: false });
    const eventId = devOutlook(account).events[0]!.id;
    const { etag } = await writer.get(eventId);

    const patch = { op: 'patch' as const, eventId, body: { summary: '저녁', start: at('18:00'), end: at('19:00') }, back: { summary: '점심' }, etag, notify: false };
    await writer.apply(patch);
    await expect(writer.apply(patch)).resolves.toMatchObject({ op: 'patch', body: { summary: '점심' } });
    // 남이 바꾼 것은 그대로 둔다.
    await expect(writer.apply({ ...patch, body: { summary: '회식' } })).rejects.toThrow();

    await writer.apply({ op: 'remove', eventId, notify: false });
    await expect(writer.apply({ op: 'remove', eventId, notify: false })).resolves.toBeNull();
  });

  it('반복 규칙은 오가도 같다', () => {
    for (const rule of ['FREQ=DAILY', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE', 'FREQ=MONTHLY;COUNT=3;BYMONTHDAY=15', 'FREQ=MONTHLY;BYDAY=-1FR', 'FREQ=YEARLY;UNTIL=20301231;BYMONTHDAY=5']) {
      expect(ruleOf(recurrenceOf(`RRULE:${rule}`, '2027-01-05'))).toBe(`RRULE:${rule}`);
    }
  });
});
