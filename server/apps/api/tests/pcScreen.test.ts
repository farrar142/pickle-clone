import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { pcCommands, pcs, permissionRequests, tasks } from '@pickle/db';
import { createPermissionCardTx, createTaskCard, WsPcDirectory } from '@pickle/events';
import { appRevokeMessage, pairCodeHash, verifyByPc, type PairLookupResponse, type PcAppView, type PcCall, type ScreenActCard } from '@pickle/pc-protocol';
import { FakePc, FakePhone, type FakePcOptions } from '@pickle/pc-protocol/testing';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const card: ScreenActCard = {
  kind: 'screen-act', appId: 'a'.repeat(43), program: '채팅', windowTitle: '민지', target: '보내기', fields: [{ name: '메시지', value: '곧 가' }], selected: [], typed: '곧 가',
  preview: { id: 'p1', sha256: createHash('sha256').update(PNG).digest('base64url'), rect: [1, 2, 3, 4] },
};

describe('화면 조작 API', () => {
  let h: Harness;
  let base: string;
  let directory: WsPcDirectory;
  const allowed: string[] = ['nobody'];
  const screenUsers: string[] = [];

  beforeAll(async () => {
    h = await createHarness({ pcUserIds: allowed, pcScreenUserIds: screenUsers });
    base = await h.app.listen({ port: 0, host: '127.0.0.1' });
    directory = new WsPcDirectory(h.t.db, h.redis);
  });
  afterAll(async () => {
    directory.close();
    await h.close();
  });

  const inject = (s: Session, method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
    h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });

  async function setup(options: FakePcOptions = {}, screen = true) {
    const s = await newSession(h);
    const userId = s.user.id;
    allowed.push(userId);
    if (screen) screenUsers.push(userId);
    const phone = new FakePhone('시험 사용자', () => h.clock.now);
    let apps: PcAppView[] = [{ appId: 'a'.repeat(43), name: '채팅', publisher: 'CN=Example', location: 'C:\\Apps\\chat.exe' }];
    const pc = new FakePc({ now: () => h.clock.now, screen: { available: async () => true, apps: () => apps, revoke: (id) => (apps = apps.filter((a) => a.appId !== id)) }, ...options });
    const pairing = await pc.startPairing(base);
    const found = (await inject(s, 'POST', '/v1/pcs/pair/lookup', { codeHash: pairCodeHash(pairing.code) })).json() as PairLookupResponse;
    expect((await inject(s, 'POST', '/v1/pcs/pair/confirm', phone.confirm(pairing.code, found, '거실', 'ask_when_needed'))).statusCode).toBe(204);
    pc.register((await pairing.poll())!);
    return { s, userId, phone, pc, pcId: pairing.pcId, left: () => apps };
  }

  const row = async (pcId: string) => (await h.t.db.select().from(pcs).where(eq(pcs.id, pcId)))[0]!;

  it('켜지 않은 사용자에게는 경로가 없고 화면 능력도 받지 않는다', async () => {
    const { s, pc, pcId } = await setup({}, false);
    await pc.connect();
    expect((await inject(s, 'GET', `/v1/pcs/${pcId}/apps`)).statusCode).toBe(404);
    expect((await inject(s, 'GET', '/v1/pc/previews/p1')).statusCode).toBe(404);
    expect((await row(pcId)).screen).toBe(false);
    await pc.disconnect();
  });

  it('다루는 프로그램을 보고 끈다. 꺼진 PC 는 다음에 붙을 때 끈다', async () => {
    h.clock.now += 61_000;
    const { s, pc, pcId, left } = await setup();
    const url = `/v1/pcs/${pcId}/apps`;
    const nonce = 'n'.repeat(22);
    expect((await inject(s, 'GET', url)).json()).toEqual({ online: false, items: [] });
    await pc.connect();
    await expect.poll(async () => (await row(pcId)).screen).toBe(true);
    expect((await inject(s, 'GET', url)).json()).toMatchObject({ online: true, items: [{ name: '채팅' }] });

    const revoked = (await inject(s, 'DELETE', `${url}/${'a'.repeat(43)}`, { nonce })).json() as { status: string; signature: string };
    expect(revoked.status).toBe('revoked');
    expect(verifyByPc((await row(pcId)).pcPublicKey, appRevokeMessage(pcId, 'a'.repeat(43), nonce), revoked.signature)).toBe(true);
    expect(left()).toEqual([]);
    expect((await row(pcId)).pendingRevokes).toEqual({});

    await pc.disconnect();
    await expect.poll(async () => (await inject(s, 'GET', url)).json().online).toBe(false);
    expect((await inject(s, 'DELETE', `${url}/${'b'.repeat(43)}`, { nonce })).json()).toEqual({ status: 'pending' });
    expect((await row(pcId)).pendingRevokes).toEqual({ ['b'.repeat(43)]: nonce });
    await pc.connect();
    await expect.poll(async () => (await row(pcId)).pendingRevokes).toEqual({});
    await pc.disconnect();
  });

  it('창 그림은 열린 카드의 주인만 받고, 승인은 화면 카드의 서명만 받는다', async () => {
    h.clock.now += 61_000;
    const u = await setup({ judge: async () => ({ kind: 'ask', reasons: ['send'], folder: '', screen: card, preview: PNG.toString('base64') }) });
    await u.pc.connect();
    const [task] = await h.t.db.insert(tasks).values({ userId: u.userId, title: '답장', status: 'awaiting_permission', pcTask: true, pcId: u.pcId }).returning({ id: tasks.id });
    await createTaskCard(h.t.db, h.redis, { userId: u.userId, taskId: task!.id, state: { title: '답장', status: 'awaiting_permission', currentLabel: null, startedAt: null, finishedAt: null, steps: [] } });
    const call: PcCall = { id: randomUUID(), taskId: task!.id, seq: 1, tool: 'screen_press', input: { ref: 'send', effect: 'none' }, level: 'ask_when_needed', tainted: false };
    const reply = await directory.send(u.userId, u.pcId, call, { timeoutMs: 4000 });
    if (reply.status !== 'ask') throw new Error(reply.status);
    expect(reply.ask.previewData).toBeUndefined();

    const options = [{ id: 'deny', label: '하지 않기', declines: true }];
    const [req] = await h.t.db
      .insert(permissionRequests)
      .values({ userId: u.userId, taskId: task!.id, callId: 'c1', kind: 'pc', emoji: '💻', title: '거실에서 해도 될까요?', rows: [], options, holdUntil: new Date(h.clock.now + 60_000), pc: { type: 'approve', request: { pcId: u.pcId, taskId: task!.id, seq: 1, tool: call.tool, input: call.input, ...reply.ask } } })
      .returning({ id: permissionRequests.id });
    await h.t.db.transaction((tx) => createPermissionCardTx(tx, { userId: u.userId, taskId: task!.id, requestId: req!.id, state: { requestId: req!.id, emoji: '💻', title: '거실에서 해도 될까요?', rows: [], options, status: 'open', answerText: null, answeredBy: null, ...({ pc: { screen: reply.ask.screen, input: call.input } } as object) } }));

    const shot = await inject(u.s, 'GET', '/v1/pc/previews/p1');
    expect([shot.statusCode, shot.headers['content-type'], shot.headers['cache-control']]).toEqual([200, 'image/png', 'no-store']);
    expect(shot.rawPayload.equals(PNG)).toBe(true);
    const other = await setup();
    expect((await inject(other.s, 'GET', '/v1/pc/previews/p1')).statusCode).toBe(404);

    const approve = (signature: string) => inject(u.s, 'POST', `/v1/pc/approvals/${req!.id}`, { nonce: reply.ask.nonce, signature });
    const old = { ...reply.ask, screen: undefined };
    expect((await approve(u.phone.approve(u.pcId, call, old).signature)).statusCode).toBe(403);
    expect((await approve(u.phone.approve(u.pcId, call, { ...reply.ask, screen: { ...card, typed: '못 가' } }).signature)).statusCode).toBe(403);
    expect((await approve(u.phone.approve(u.pcId, call, reply.ask).signature)).statusCode).toBe(204);
    expect((await inject(u.s, 'GET', '/v1/pc/previews/p1')).statusCode).toBe(404);

    await h.t.db.insert(pcCommands).values({ userId: u.userId, pcId: u.pcId, taskId: task!.id, seq: 1, tool: 'screen_press', detail: '', program: '채팅', outcome: 'approved' });
    expect((await inject(u.s, 'GET', `/v1/pcs/${u.pcId}/commands`)).json()).toMatchObject({ items: [{ tool: 'screen_press', detail: '채팅' }] });
    await u.pc.disconnect();
  });

  it('PC 의 손 뗌·멈추기 알림은 기다리는 카드를 잇고, 도는 일은 멈춘다', async () => {
    h.clock.now += 61_000;
    const signals: Array<(type: 'screen_idle' | 'screen_locked' | 'screen_stopped', taskId: string) => void> = [];
    const u = await setup({ screen: { available: async () => true, apps: () => [], revoke: () => {}, subscribe: (listener) => (signals.push(listener), () => {}) } });
    await u.pc.connect();
    await expect.poll(() => signals.length).toBe(1);

    const waiting = async (type: 'busy' | 'locked') => {
      const [task] = await h.t.db.insert(tasks).values({ userId: u.userId, title: '답장', status: 'awaiting_permission', pcTask: true, pcId: u.pcId }).returning({ id: tasks.id });
      await createTaskCard(h.t.db, h.redis, { userId: u.userId, taskId: task!.id, state: { title: '답장', status: 'awaiting_permission', currentLabel: null, startedAt: null, finishedAt: null, steps: [] } });
      const options = [{ id: 'stop', label: '그만두기', declines: true }];
      const [req] = await h.t.db
        .insert(permissionRequests)
        .values({ userId: u.userId, taskId: task!.id, callId: 'c1', kind: 'pc', emoji: '💻', title: '기다려요', rows: [], options, holdUntil: new Date(h.clock.now + 60_000), pc: { type, pcId: u.pcId } })
        .returning({ id: permissionRequests.id });
      await h.t.db.transaction((tx) => createPermissionCardTx(tx, { userId: u.userId, taskId: task!.id, requestId: req!.id, state: { requestId: req!.id, emoji: '💻', title: '기다려요', rows: [], options, status: 'open', answerText: null, answeredBy: null } }));
      return { taskId: task!.id, requestId: req!.id };
    };
    const answered = async (id: string) => (await h.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, id)))[0]!;

    // 잠긴 대기는 손을 뗐다는 알림으로 잇지 않는다.
    const locked = await waiting('locked');
    const busy = await waiting('busy');
    signals[0]!('screen_idle', locked.taskId);
    signals[0]!('screen_idle', busy.taskId);
    await expect.poll(async () => (await answered(busy.requestId)).status).toBe('answered');
    expect((await answered(locked.requestId)).status).toBe('open');
    await expect.poll(() => h.resumes).toContainEqual(busy);

    signals[0]!('screen_stopped', locked.taskId);
    await expect.poll(async () => await answered(locked.requestId)).toMatchObject({ status: 'answered', optionId: 'stop', answeredBy: 'button' });

    const [running] = await h.t.db.insert(tasks).values({ userId: u.userId, title: '답장', status: 'running', pcTask: true, pcId: u.pcId }).returning({ id: tasks.id });
    signals[0]!('screen_stopped', running!.id);
    await expect.poll(async () => (await h.t.db.select().from(tasks).where(eq(tasks.id, running!.id)))[0]!.interrupt).toMatchObject({ kind: 'cancel' });

    // 도구 사이에 PC 에서 멈춘 일은 허락 카드가 열려 있어도 끝난다.
    const asking = await waiting('locked');
    await h.t.db.update(permissionRequests).set({ pc: { type: 'approve', request: {} } as never }).where(eq(permissionRequests.id, asking.requestId));
    u.pc.runtime!.halt(asking.taskId);
    await expect.poll(async () => (await answered(asking.requestId)).status).toBe('answered');
    await expect.poll(async () => (await h.t.db.select().from(tasks).where(eq(tasks.id, asking.taskId)))[0]!.status).toBe('succeeded');
    await u.pc.disconnect();
  });
});
