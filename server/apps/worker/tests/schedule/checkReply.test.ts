// 답장 확인 예약(#484, 명세 06 §4). 네이버는 가짜 IMAP, 지메일은 가짜 구글, 읽는 모델은 목 모델.
import { generateKeyPairSync, sign } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectFlows, connections, messages, scheduleRuns, schedules, vaultKeys } from '@pickle/db';
import { pullSchedule, removeSchedule } from '@pickle/events';
import { loadConnectSettings, NAVER_FLOW } from '@pickle/protocol';
import { itemBindBytes } from '@pickle/vault';
import { FakeSecretVault, fakeRecord } from '@pickle/vault/testing';
import { DEV_IMAP_ACCOUNT, startDevImap, type DevImap } from '../../../api/src/dev/devImap.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import { answerLookUp } from '../../src/chat/lookUp.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { checkReplyFeature, NO_REPLY_PUSH_TITLE, REPLIED_PUSH_TITLE, takeReplyMark } from '../../src/schedule/checkReply.js';
import { sweepSchedules } from '../../src/schedule/engine.js';
import { scriptedRouter, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let imap: DevImap;
let deps: FeatureDeps;
const vault = new FakeSecretVault();
const notices: Array<{ title: string }> = [];
// 답장은 「받은 때」가 예약을 잡은 때보다 뒤여야 한다(IMAP 의 시각은 초까지다).
let clock = new Date(Date.now() - 60_000);
let reply = '';
const scripted = scriptedRouter(() => textReply(reply));
const tomorrow = () => new Date(clock.getTime() + 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });

beforeAll(async () => {
  e = await createEnv();
  imap = await startDevImap({ host: '127.0.0.1', port: 0, httpPort: 0 });
  const connect = loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PERSONAL_DATA_PROVIDERS: 'anthropic', DEV_IMAP_ALLOW: '1', NAVER_IMAP_HOST: '127.0.0.1', NAVER_IMAP_PORT: String(imap.port) });
  deps = {
    db: e.t.db, redis: e.redis, now: () => clock, router: scripted.router, connect, queues: e.queues, vault,
    push: { sendNotice: async (_u: string, n: { title: string }) => void notices.push(n) } as never,
  };
});
afterAll(async () => {
  imap.close();
  await e.close();
});

async function connected(): Promise<string> {
  // 가짜 IMAP 의 계정은 하나라 앞 사용자의 연결을 치운다.
  await e.t.db.delete(connections);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const signPk = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
  const userId = await newSettingUser(e);
  const keyId = `fake-${userId}`;
  await e.t.db.insert(vaultKeys).values({ userId, keyId, signPk, logPk: 'x' });
  const record = fakeRecord({ id: `naver-${userId}`, userId, keyId });
  vault.put(userId, record.id, 'value', DEV_IMAP_ACCOUNT.password);
  const bind = sign(null, itemBindBytes({ userId, recordIds: [record.id], sites: ['naver.com'], allowPlain: false }), privateKey).toString('base64url');
  const state = `naver-${userId}`;
  await e.t.db.insert(connectFlows).values({ state, userId, sessionId: crypto.randomUUID(), codeVerifier: '', appChallenge: NAVER_FLOW, code: JSON.stringify({ email: DEV_IMAP_ACCOUNT.email, record, bind }), expiresAt: new Date(Date.now() + 600_000) });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: state });
  return userId;
}

const bubbles = async (userId: string) =>
  (await e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'))).orderBy(asc(messages.seq))).map((m) => m.body as { text: string; external?: boolean; scheduleId?: string });
const scheduled = (userId: string) => e.t.db.select().from(schedules).where(eq(schedules.userId, userId));
const ask = (userId: string, mayCheckReply = true) => answerLookUp(deps, { userId, asked: '등산 모임 답 왔어?', args: { kind: 'mail', query: '등산' }, clientId: `lookup:${Math.random()}`, mayCheckReply });

/** 때를 당겨 실행 하나를 돌린다. */
async function runDue(userId: string, scheduleId: string) {
  await pullSchedule(e.t.db, userId, scheduleId, clock);
  await sweepSchedules(deps);
  const [run] = await e.t.db.select().from(scheduleRuns).where(and(eq(scheduleRuns.scheduleId, scheduleId), eq(scheduleRuns.status, 'queued')));
  await checkReplyFeature.scheduleJobs!.check_reply!(deps, { kind: 'check_reply', userId, runId: run!.id });
  return (await e.t.db.select().from(scheduleRuns).where(eq(scheduleRuns.id, run!.id)))[0]!;
}

describe('정해진 꼴', () => {
  it('떼어 내고, 틀린 꼴도 보이는 글에는 남기지 않는다', () => {
    expect(takeReplyMark('아직 답이 없어요.\n[답장확인] {"mail": 1, "date": "2026-01-02"}')).toEqual({ text: '아직 답이 없어요.', mark: { mail: 1, date: '2026-01-02' } });
    for (const bad of ['{"mail":"1","date":"2026-01-02"}', '{"mail":1,"date":"내일"}', '{깨짐', '']) expect(takeReplyMark(`없어요.\n[답장 확인] ${bad}`)).toEqual({ text: '없어요.', mark: null });
  });
});

describe('답장 확인 예약', () => {
  it('고정 제목으로 잡고, 내가 보낸 것은 넘기고, 답장이 오면 바깥 내용 말풍선으로 알리고 끝낸다', async () => {
    const userId = await connected();
    reply = `아직 답이 없어요.\n[답장확인] {"mail": 1, "date": "${tomorrow()}"}`;
    await ask(userId);
    const [s] = await scheduled(userId);
    expect(s).toMatchObject({ kind: 'check_reply', madeBy: 'pickle', state: 'on', rule: { every: 'daily', time: '09:00' }, target: { origin: 'reply_check', thread: '<1@dev-imap>', key: '<1@dev-imap>' } });
    expect(s!.title).toMatch(/^답장 확인 · \d+월 \d+일$/);
    expect(s!.instruction).toBe('나 · Re: 토요일 등산 모임');
    expect(s!.nextAt!.toISOString()).toBe(new Date(`${tomorrow()}T09:00:00+09:00`).toISOString());
    const [answer, notice] = (await bubbles(userId)).slice(-2);
    expect(answer).toEqual({ text: '아직 답이 없어요.', external: true });
    expect(notice).toMatchObject({ external: true, scheduleId: s!.id });
    expect(scripted.seen.at(-1)!.system).toContain('[답장확인]');

    // 같은 대화는 다시 잡지 않는다.
    await ask(userId);
    expect(await scheduled(userId)).toHaveLength(1);

    // 보낸 메일함에 있는 것과 내 주소에서 온 것은 답장이 아니다.
    imap.deliver({ from: ['나', DEV_IMAP_ACCOUNT.email], subject: 'Re: 토요일 등산 모임', inReplyTo: '<1@dev-imap>' });
    notices.length = 0;
    expect((await runDue(userId, s!.id)).status).toBe('succeeded');
    expect((await bubbles(userId)).at(-1)).toEqual({ text: '아직 답장이 없어요.\n나 · Re: 토요일 등산 모임', external: true });
    expect(notices.map((n) => n.title)).toEqual([NO_REPLY_PUSH_TITLE]);
    expect((await scheduled(userId))[0]!.state).toBe('on');

    // 다음 확인에도 답이 없으면 말하지 않는다.
    const said = (await bubbles(userId)).length;
    clock = new Date(clock.getTime() + 60_000);
    expect((await runDue(userId, s!.id)).status).toBe('succeeded');
    expect(await bubbles(userId)).toHaveLength(said);
    expect(notices).toHaveLength(1);
    notices.length = 0;

    imap.deliver({ from: ['김서연', 'seoyeon@example.com'], subject: 'Re: 토요일 등산 모임', inReplyTo: '<1@dev-imap>' });
    clock = new Date(clock.getTime() + 1_000);
    expect((await runDue(userId, s!.id)).status).toBe('succeeded');
    expect((await bubbles(userId)).at(-1)).toEqual({ text: '답장이 왔어요.\n김서연 · Re: 토요일 등산 모임', external: true });
    expect(notices.map((n) => n.title)).toEqual([REPLIED_PUSH_TITLE]);
    expect((await scheduled(userId))[0]!.state).toBe('ended');
  });

  it('예약 실행의 물음·틀린 번호·지난 날짜·지운 대상은 잡지 않는다', async () => {
    const userId = await connected();
    reply = `없어요.\n[답장확인] {"mail": 1, "date": "${tomorrow()}"}`;
    await ask(userId, false);
    expect(scripted.seen.at(-1)!.system).not.toContain('[답장확인]');
    expect((await bubbles(userId)).at(-1)!.text).toBe('없어요.');
    for (const bad of [`{"mail": 9, "date": "${tomorrow()}"}`, '{"mail": 1, "date": "2000-01-01"}']) {
      reply = `없어요.\n[답장확인] ${bad}`;
      await ask(userId);
    }
    expect(await scheduled(userId)).toEqual([]);

    reply = `없어요.\n[답장확인] {"mail": 1, "date": "${tomorrow()}"}`;
    await ask(userId);
    const [s] = await scheduled(userId);
    await removeSchedule(e.t.db, e.redis, { userId, id: s!.id }, clock);
    await ask(userId);
    expect(await scheduled(userId)).toHaveLength(1);
  });

  it('연결을 끊으면 그 대상의 예약을 지운다', async () => {
    const userId = await connected();
    reply = `없어요.\n[답장확인] {"mail": 1, "date": "${tomorrow()}"}`;
    await ask(userId);
    const [row] = await e.t.db.update(connections).set({ status: 'disconnecting' }).where(eq(connections.userId, userId)).returning();
    await linkFeature.connectJobs!.disconnect!(deps, { kind: 'disconnect', userId, connectionId: row!.id, deleteMemories: false });
    expect((await scheduled(userId))[0]).toMatchObject({ state: 'ended', instruction: '' });
    expect((await scheduled(userId))[0]!.deletedAt).not.toBeNull();
  });
});
