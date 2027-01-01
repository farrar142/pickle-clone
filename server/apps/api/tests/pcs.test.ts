import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { cards, messages, pcCommands, pcs, permissionRequests, tasks } from '@pickle/db';
import { createPermissionCardTx, createTaskCard, WsPcDirectory, PC_REQUEST_CHANNEL, suspendAccount, releaseAccount } from '@pickle/events';
import { approvalMessage, inputHash, INLINE_RESULT_LIMIT, MAX_PCS, pairCodeHash, signByPhone, type PcCall, type PcListResponse, type PairLookupResponse } from '@pickle/pc-protocol';
import { FakePc, FakePhone } from '@pickle/pc-protocol/testing';
import { answerPermission } from '../src/permission.js';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

const call = (over: Partial<PcCall> = {}): PcCall => ({ id: randomUUID(), taskId: randomUUID(), seq: 1, tool: 'pc_list', input: { path: '피클' }, level: 'ask_when_needed', tainted: false, ...over });

describe('시험 앱', () => {
  it('PC 를 청하지 않으면 PC 요청 채널을 듣지 않는다: 같은 Redis 를 쓰는 다른 시험의 PC 에 답하지 않는다', async () => {
    const before = await createHarness({ pcEnabled: false });
    const listeners = async () => Number((await before.redis.pubsub('NUMSUB', PC_REQUEST_CHANNEL))[1]);
    const count = await listeners();
    const plain = await createHarness();
    expect(await listeners()).toBe(count);
    await plain.close();
    await before.close();
  });
});

describe('PC_ENABLED=0 인 api', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({ pcEnabled: false });
  });
  afterAll(() => h.close());

  it('PC 경로는 모두 404 다', async () => {
    const s = await newSession(h);
    for (const [method, url] of [['GET', '/v1/pcs'], ['POST', '/v1/pc/pair'], ['POST', '/v1/pcs/pair/lookup'], ['GET', `/v1/pcs/${randomUUID()}/apps`], ['GET', '/v1/pc/previews/p1'], ['GET', `/v1/pc/ws?pc=${randomUUID()}`]] as const) {
      expect((await h.app.inject({ method, url, headers: bearer(s), ...(method === 'POST' ? { payload: {} } : {}) })).statusCode, url).toBe(404);
    }
  });
});

describe('PC 등록과 접속', () => {
  let h: Harness;
  let base: string;
  let directory: WsPcDirectory;

  beforeAll(async () => {
    h = await createHarness({ pcEnabled: true }, { pcTimings: { graceMs: 1500, heartbeatMs: 5000 } });
    base = await h.app.listen({ port: 0, host: '127.0.0.1' });
    directory = new WsPcDirectory(h.t.db, h.redis);
  });
  afterAll(async () => {
    directory.close();
    await h.close();
  });

  async function user() {
    const s = await newSession(h);
    return { s, userId: s.user.id, phone: new FakePhone('시험 사용자', () => h.clock.now) };
  }

  const inject = (s: Session, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
    h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });

  const listed = async (s: Session) => ((await inject(s, 'GET', '/v1/pcs')).json() as PcListResponse).items;

  const newPc = () => new FakePc({ now: () => h.clock.now });

  async function register(u: Awaited<ReturnType<typeof user>>, name = '거실', pc = newPc()) {
    const pairing = await pc.startPairing(base);
    expect(await pairing.poll()).toBeNull();
    const found = (await inject(u.s, 'POST', '/v1/pcs/pair/lookup', { codeHash: pairCodeHash(pairing.code) })).json() as PairLookupResponse;
    const res = await inject(u.s, 'POST', '/v1/pcs/pair/confirm', u.phone.confirm(pairing.code, found, name, 'ask_when_needed'));
    expect(res.statusCode, res.body).toBe(204);
    pc.register((await pairing.poll())!);
    return { pc, pcId: pairing.pcId };
  }

  const send = (userId: string, pcId: string, c: PcCall) => directory.send(userId, pcId, c, { timeoutMs: 4000 });

  /** worker 가 만드는 모양의 명령 승인 대기. */
  async function waitingApproval(u: Awaited<ReturnType<typeof user>>, pcId: string, outside?: number, input: PcCall['input'] = { command: 'dir' }) {
    const [task] = await h.t.db.insert(tasks).values({ userId: u.userId, title: '파일 정리', status: 'awaiting_permission', pcTask: true, pcId }).returning({ id: tasks.id });
    await createTaskCard(h.t.db, h.redis, { userId: u.userId, taskId: task!.id, state: { title: '파일 정리', status: 'awaiting_permission', currentLabel: null, startedAt: null, finishedAt: null, steps: [] } });
    const call = { taskId: task!.id, seq: 1, tool: 'pc_run' as const, input };
    const ask = { nonce: 'fake-nonce', expiresAt: h.clock.now + 60_000, folder: 'C:\\Users\\fake\\피클', reasons: [], ...(outside === undefined ? {} : { outside }) };
    const options = [{ id: 'deny', label: '거절', declines: true }];
    const [req] = await h.t.db
      .insert(permissionRequests)
      .values({ userId: u.userId, taskId: task!.id, callId: 'c1', kind: 'pc', emoji: '💻', title: '거실 PC 에서 실행할까요?', rows: [], options, holdUntil: new Date(h.clock.now + 60_000), pc: { type: 'approve', request: { pcId, ...call, ...ask } } })
      .returning({ id: permissionRequests.id });
    await h.t.db.transaction((tx) => createPermissionCardTx(tx, { userId: u.userId, taskId: task!.id, requestId: req!.id, state: { requestId: req!.id, emoji: '💻', title: '거실 PC 에서 실행할까요?', rows: [], options, status: 'open', answerText: null, answeredBy: null } }));
    return { taskId: task!.id, requestId: req!.id, signature: u.phone.approve(pcId, call, ask).signature, nonce: ask.nonce, ask };
  }

  it('계정을 정지하면 PC 연결을 닫고 다시 붙지 못하며, 등록은 남는다', async () => {
    const u = await user();
    const { pc, pcId } = await register(u);
    const link = await pc.connect();
    await suspendAccount(h.t.db, h.redis, u.userId, '시험');
    expect(await link.closed).toMatchObject({ revoked: false });
    await expect(pc.connect()).rejects.toThrow();
    await releaseAccount(h.t.db, u.userId);
    await pc.connect();
    expect((await h.t.db.select().from(pcs).where(eq(pcs.id, pcId)))[0]!.revokedAt).toBeNull();
    await pc.disconnect();
  });

  it('명령은 등록한 폰의 서명으로만 승인된다', async () => {
    // 등록 시작의 분당 제한을 다음 시험들과 나눠 쓰지 않는다.
    h.clock.now += 61_000;
    const u = await user();
    const { pcId } = await register(u);
    const w = await waitingApproval(u, pcId);
    const approve = (s: Session, body: object) => inject(s, 'POST', `/v1/pc/approvals/${w.requestId}`, body);

    const stranger = await user();
    expect((await approve(stranger.s, { nonce: w.nonce, signature: w.signature })).statusCode).toBe(404);
    expect((await approve(u.s, { nonce: w.nonce, signature: stranger.phone.approve(pcId, { taskId: w.taskId, seq: 1, tool: 'pc_run', input: { command: 'dir' } }, { nonce: w.nonce, expiresAt: h.clock.now + 60_000, folder: '', reasons: [] }).signature })).statusCode).toBe(403);
    // 카드 선택지에 없는 「실행」을 일반 허락 답으로 넣을 수 없다.
    expect((await h.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, w.requestId)))[0]!.status).toBe('open');

    expect((await approve(u.s, { nonce: w.nonce, signature: w.signature })).statusCode).toBe(204);
    expect((await approve(u.s, { nonce: w.nonce, signature: w.signature })).statusCode).toBe(204);
    const [r] = await h.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, w.requestId));
    expect(r).toMatchObject({ status: 'answered', optionId: 'run', answeredBy: 'button', pc: { signature: w.signature } });
    const [card] = await h.t.db.select().from(cards).where(eq(cards.requestId, w.requestId));
    expect(card!.state).toMatchObject({ status: 'answered', resultText: '내 답: 실행' });
    expect(await bubblesOf(w.requestId)).toEqual([]);
  });

  const bubblesOf = (requestId: string) => h.t.db.select({ id: messages.id }).from(messages).where(eq(messages.clientId, `perm:${requestId}`));

  it('명령 카드의 거절도 말풍선 없이 카드에 남는다', async () => {
    h.clock.now += 61_000;
    const u = await user();
    const { pcId } = await register(u);
    const w = await waitingApproval(u, pcId);
    const deps = { db: h.t.db, redis: h.redis, now: () => h.clock.now };
    expect(await answerPermission(deps, { userId: u.userId, requestId: w.requestId, optionId: 'deny' })).toBe('ok');
    const [card] = await h.t.db.select().from(cards).where(eq(cards.requestId, w.requestId));
    expect(card!.state).toMatchObject({ status: 'answered', declined: true });
    expect(await bubblesOf(w.requestId)).toEqual([]);
  });

  it('비밀 값을 넣는 명령은 그것을 담은 서명만 받는다', async () => {
    h.clock.now += 61_000;
    const u = await user();
    const { pcId } = await register(u);
    const input = { command: 'deploy', secrets: [{ name: '배포 토큰', env: 'DEPLOY_TOKEN' }] };
    for (const [secrets, status] of [[false, 403], [true, 204]] as const) {
      const w = await waitingApproval(u, pcId, undefined, input);
      // 옛 앱은 같은 입력에 「비밀 값」 표시 없이 서명한다.
      const { nonce, expiresAt, folder } = w.ask;
      const old = signByPhone(u.phone.privateKey, approvalMessage({ pcId, taskId: w.taskId, seq: 1, tool: 'pc_run', inputHash: inputHash(input), folder, nonce, expiresAt }));
      const signature = secrets ? u.phone.approve(pcId, { taskId: w.taskId, seq: 1, tool: 'pc_run', input }, w.ask).signature : old;
      expect((await inject(u.s, 'POST', `/v1/pc/approvals/${w.requestId}`, { nonce: w.nonce, signature })).statusCode).toBe(status);
    }
  });

  it('바깥 글을 푸는 서명과 옛 앱의 서명을 모두 받고, 번호를 바꾼 서명은 받지 않는다', async () => {
    h.clock.now += 61_000;
    const u = await user();
    const { pcId } = await register(u);
    for (const [outside, status] of [[100, 204], [undefined, 204], [999, 403]] as const) {
      const w = await waitingApproval(u, pcId, 100);
      const signature = u.phone.approve(pcId, { taskId: w.taskId, seq: 1, tool: 'pc_run', input: { command: 'dir' } }, { ...w.ask, outside: outside as number }).signature;
      expect((await inject(u.s, 'POST', `/v1/pc/approvals/${w.requestId}`, { nonce: w.nonce, signature })).statusCode).toBe(status);
    }
  });

  it('도는 작업은 멈출 수 있고, 명령 기록은 주인만 본다', async () => {
    h.clock.now += 61_000;
    const u = await user();
    const { pcId } = await register(u);
    const [task] = await h.t.db.insert(tasks).values({ userId: u.userId, title: '빌드', status: 'running', pcTask: true, pcId }).returning({ id: tasks.id });
    expect((await inject(u.s, 'POST', `/v1/pc/tasks/${task!.id}/stop`)).statusCode).toBe(204);
    expect((await h.t.db.select().from(tasks).where(eq(tasks.id, task!.id)))[0]!.interrupt).toMatchObject({ kind: 'cancel' });
    expect((await h.t.db.select().from(tasks).where(eq(tasks.id, task!.id)))[0]!.cancelRequestedAt).not.toBeNull();
    await h.t.db.update(tasks).set({ status: 'succeeded' }).where(eq(tasks.id, task!.id));
    expect((await inject(u.s, 'POST', `/v1/pc/tasks/${task!.id}/stop`)).statusCode).toBe(409);

    await h.t.db.insert(pcCommands).values({ userId: u.userId, pcId, taskId: task!.id, seq: 1, tool: 'pc_run', detail: 'dir', outcome: 'approved', exitCode: 0 });
    expect((await inject(u.s, 'GET', `/v1/pcs/${pcId}/commands`)).json()).toMatchObject({ items: [{ tool: 'pc_run', detail: 'dir', outcome: 'approved', exitCode: 0 }] });
    await h.t.db.insert(pcCommands).values({ userId: u.userId, pcId, taskId: task!.id, seq: 2, tool: 'pc_run', detail: 'sleep 60', outcome: 'stopped' });
    expect((await inject(u.s, 'GET', `/v1/pcs/${pcId}/commands`)).json().items).toContainEqual(expect.objectContaining({ detail: 'sleep 60', outcome: 'failed', end: 'stopped', statusText: '멈췄어요' }));
    await h.t.db.insert(pcCommands).values({ userId: u.userId, pcId, taskId: task!.id, seq: 3, tool: 'pc_run', detail: 'del a', outcome: 'rejected' });
    expect((await inject(u.s, 'GET', `/v1/pcs/${pcId}/commands`)).json().items).toContainEqual(expect.objectContaining({ detail: 'del a', statusText: '하지 않았어요' }));
    expect((await inject((await user()).s, 'GET', `/v1/pcs/${pcId}/commands`)).statusCode).toBe(404);
    h.clock.now += 61_000;
  });

  it('등록하면 목록에 보이고, 붙으면 켜짐 끊으면 꺼짐이다', async () => {
    const u = await user();
    const { pc, pcId } = await register(u);
    expect(await listed(u.s)).toMatchObject([{ id: pcId, name: '거실', online: false, cap: { level: 'ask_when_needed', serial: 1 } }]);
    await pc.connect();
    expect(await listed(u.s)).toMatchObject([{ id: pcId, online: true }]);
    expect(await directory.list(u.userId)).toMatchObject([{ id: pcId, online: true }]);
    await pc.disconnect();
    await expect.poll(async () => (await listed(u.s))[0]!.online).toBe(false);
    expect((await listed(u.s))[0]!.lastSeenAt).not.toBeNull();

    // worker 는 연결을 쥐지 않아 Redis 로 끊기를 시킨다(계정 삭제).
    await pc.connect();
    await h.redis.publish(PC_REQUEST_CHANNEL, JSON.stringify({ kind: 'revoke', userId: u.userId, pcId }));
    await expect.poll(async () => (await listed(u.s))[0]!.online).toBe(false);
    await pc.disconnect();
  });

  it('서버가 시키고 PC 가 답한다: 물음·서명·실행, 큰 답은 올린다', async () => {
    const u = await user();
    const big = 'x'.repeat(INLINE_RESULT_LIMIT);
    const { pc, pcId } = await register(u, '거실', new FakePc({ now: () => h.clock.now, execute: async (c) => ({ ok: true, output: { text: c.tool === 'pc_read' ? big : '했어요' } }) }));
    await pc.connect();
    expect(await send(u.userId, pcId, call({ tool: 'pc_read', input: { path: '피클' } }))).toMatchObject({ status: 'done', output: { text: big } });

    const run = call({ tool: 'pc_run', input: { command: 'dir', explain: '목록' }, seq: 2 });
    const asked = await send(u.userId, pcId, run);
    if (asked.status !== 'ask') throw new Error(asked.status);
    const approved = { ...run, id: randomUUID(), approval: u.phone.approve(pcId, run, asked.ask) };
    expect(await send(u.userId, pcId, approved)).toMatchObject({ status: 'done', output: { text: '했어요' } });
    await pc.disconnect();
  });

  it('남의 PC 와 꺼진 PC 는 offline 이다', async () => {
    const u = await user();
    const other = await user();
    const { pc, pcId } = await register(u);
    expect(await send(u.userId, pcId, call())).toEqual({ status: 'offline' });
    await pc.connect();
    expect(await send(other.userId, pcId, call())).toEqual({ status: 'offline' });
    await pc.disconnect();
  });

  it('도중에 끊겨도 다시 붙으면 답이 오고, 두 번 실행하지 않는다. 안 붙으면 offline', async () => {
    const u = await user();
    let runs = 0;
    let started!: () => void;
    let finish!: () => void;
    const running = () => new Promise<void>((r) => (started = r));
    const pc = new FakePc({
      now: () => h.clock.now,
      execute: async () => {
        runs++;
        started();
        await new Promise<void>((r) => (finish = r));
        return { ok: true, output: { text: '끝' } };
      },
    });
    const { pcId } = await register(u, '서재', pc);
    await pc.connect();

    let began = running();
    const first = send(u.userId, pcId, call());
    await began;
    await pc.disconnect();
    finish();
    await pc.connect();
    expect(await first).toMatchObject({ status: 'done', output: { text: '끝' } });
    expect(runs).toBe(1);

    began = running();
    const second = send(u.userId, pcId, call({ seq: 2 }));
    await began;
    await pc.disconnect();
    expect(await second).toEqual({ status: 'offline', sent: true });
    finish();

    // 끊긴 사이에 멈춘 부름은 새로 읽은 것으로 세지 않는다.
    await pc.connect();
    began = running();
    const stopped = call({ seq: 3 });
    const third = send(u.userId, pcId, stopped);
    await began;
    await pc.disconnect();
    await expect.poll(async () => (await listed(u.s))[0]!.online).toBe(false);
    await directory.cancel(u.userId, pcId, stopped.id);
    expect(await third).toMatchObject({ status: 'rejected', code: 'stopped', read: false });
    finish();
  });

  it('이름을 바꾸고 상한을 낮춘다. 옛 상한과 남의 서명은 받지 않는다', async () => {
    const u = await user();
    const { pc, pcId } = await register(u);
    await pc.connect();
    const cap = u.phone.cap(pcId, u.userId, 'ask_always');
    expect((await inject(u.s, 'PATCH', `/v1/pcs/${pcId}`, { name: '작업실', cap })).statusCode).toBe(204);
    expect(await listed(u.s)).toMatchObject([{ name: '작업실', cap: { level: 'ask_always', serial: 2 } }]);
    await expect.poll(() => pc.runtime!.cap?.serial).toBe(2);
    expect((await inject(u.s, 'PATCH', `/v1/pcs/${pcId}`, { cap })).json()).toMatchObject({ error: { code: 'stale_cap' } });
    const forged = new FakePhone().cap(pcId, u.userId, 'ask_when_needed');
    expect((await inject(u.s, 'PATCH', `/v1/pcs/${pcId}`, { cap: forged })).statusCode).toBe(400);
    await pc.disconnect();
  });

  it('앱에서 끊으면 PC 가 알고, 다시 붙지 못하며, 목록에서 빠진다', async () => {
    const u = await user();
    const { pc, pcId } = await register(u);
    const link = await pc.connect();
    expect((await inject(u.s, 'DELETE', `/v1/pcs/${pcId}`)).statusCode).toBe(204);
    expect(await link.closed).toMatchObject({ revoked: true });
    await expect(pc.connect()).rejects.toThrow();
    expect(await listed(u.s)).toEqual([]);
    expect(await send(u.userId, pcId, call())).toEqual({ status: 'offline' });
  });

  it('이름은 겹치지 않고 다섯 대까지다. 남의 PC 는 건드리지 못한다', async () => {
    const u = await user();
    const first = await register(u, '1');
    const pc = newPc();
    const pairing = await pc.startPairing(base);
    const found = (await inject(u.s, 'POST', '/v1/pcs/pair/lookup', { codeHash: pairCodeHash(pairing.code) })).json() as PairLookupResponse;
    expect((await inject(u.s, 'POST', '/v1/pcs/pair/confirm', u.phone.confirm(pairing.code, found, '1'))).json()).toMatchObject({ error: { code: 'name_taken' } });
    const other = await user();
    expect((await inject(other.s, 'DELETE', `/v1/pcs/${first.pcId}`)).statusCode).toBe(404);

    const spare = { userId: u.userId, pcPublicKey: 'fake', phonePublicKey: 'fake', cap: {}, version: '1.0.0' };
    await h.t.db.insert(pcs).values(Array.from({ length: MAX_PCS - 1 }, (_, i) => ({ ...spare, id: randomUUID(), name: `남는 ${i}` })));
    const sixth = await newPc().startPairing(base);
    const sixthFound = (await inject(u.s, 'POST', '/v1/pcs/pair/lookup', { codeHash: pairCodeHash(sixth.code) })).json() as PairLookupResponse;
    expect((await inject(u.s, 'POST', '/v1/pcs/pair/confirm', u.phone.confirm(sixth.code, sixthFound, '6'))).json()).toMatchObject({ error: { code: 'pc_limit' } });
  });

  it('코드 확인은 계정마다 10분에 다섯 번이다', async () => {
    const u = await user();
    const lookup = () => inject(u.s, 'POST', '/v1/pcs/pair/lookup', { codeHash: pairCodeHash('ABCDEFGHJKMNPQRS') });
    for (let i = 0; i < 5; i++) expect((await lookup()).statusCode).toBe(404);
    expect((await lookup()).statusCode).toBe(429);
  });
});
