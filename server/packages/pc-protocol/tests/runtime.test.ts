import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { APPROVAL_TTL_MS, type PcCall } from '../src/index.js';
import { PcRuntime, type Journal, type JournalEntry } from '../src/runtime.js';
import { FakePcDirectory, FakePhone, fakeJudge, reviewExecute } from '../src/testing.js';

const PC = randomUUID();
const USER = randomUUID();

const call = (over: Partial<PcCall> = {}): PcCall => ({ id: randomUUID(), taskId: 't1', seq: 1, tool: 'pc_delete', input: { path: '피클\\a.txt' }, level: 'ask_when_needed', tainted: false, ...over });

function setup(journal?: Journal) {
  const clock = { now: 1_000_000 };
  const phone = new FakePhone('시험', () => clock.now);
  let runs = 0;
  const runtime = new PcRuntime({ pcId: PC, userId: USER, phonePublicKey: phone.publicKey, judge: fakeJudge, execute: async () => ({ ok: true, output: { text: String(++runs) } }), now: () => clock.now, ...(journal ? { journal } : {}) });
  const asked = async (c: PcCall) => {
    const r = await runtime.handle(c);
    if (r.status !== 'ask') throw new Error(r.status);
    return r.ask;
  };
  return { clock, phone, runtime, asked, runs: () => runs };
}

describe('PcRuntime', () => {
  it('서명한 요청은 한 번만 실행하고 다시 물으면 같은 결과다', async () => {
    const { phone, runtime, asked, runs } = setup();
    const c = call();
    const approved = { ...c, approval: phone.approve(PC, c, await asked(c)) };
    const [a, b] = await Promise.all([runtime.handle(approved), runtime.handle(approved)]);
    expect(a).toMatchObject({ status: 'done', output: { text: '1' } });
    expect(b).toEqual(a);
    expect(await runtime.handle(c)).toEqual(a);
    expect(await runtime.handle({ ...c, input: { path: '다른' } })).toMatchObject({ status: 'rejected', code: 'seq_mismatch' });
    expect(runs()).toBe(1);
  });

  it('남의 서명, 다른 요청의 승인, 지난 승인은 실행하지 않는다', async () => {
    const { clock, phone, runtime, asked, runs } = setup();
    const c = call();
    const ask = await asked(c);
    expect(await runtime.handle({ ...c, approval: new FakePhone().approve(PC, c, ask) })).toMatchObject({ code: 'bad_signature' });
    const other = call({ seq: 2 });
    expect(await runtime.handle({ ...other, approval: phone.approve(PC, c, ask) })).toMatchObject({ code: 'unknown_nonce' });
    clock.now += APPROVAL_TTL_MS;
    expect(await runtime.handle({ ...c, approval: phone.approve(PC, c, ask) })).toMatchObject({ code: 'expired' });
    expect(runs()).toBe(0);
  });

  it('시작만 적힌 순번은 unknown, 모르는 도구와 틀린 입력은 막는다', async () => {
    const entries = new Map<string, JournalEntry>();
    const journal: Journal = { get: (k) => entries.get(k), put: (k, e) => void entries.set(k, { fingerprint: e.fingerprint }) };
    const { phone, runtime, asked, runs } = setup(journal);
    const c = call();
    await runtime.handle({ ...c, approval: phone.approve(PC, c, await asked(c)) });
    expect(await runtime.handle(c)).toMatchObject({ status: 'unknown' });
    expect(await runtime.handle(call({ seq: 2, tool: 'pc_nope' as PcCall['tool'] }))).toMatchObject({ status: 'blocked', code: 'bad_input' });
    expect(await runtime.handle(call({ seq: 3, input: {} }))).toMatchObject({ status: 'blocked' });
    expect(runs()).toBe(1);
  });

  it('상한은 번호가 커지는 폰 서명만 받고 요청의 수준을 낮춘다', async () => {
    const { phone, runtime } = setup();
    const read = call({ tool: 'pc_list', input: { path: '피클' } });
    const first = phone.cap(PC, USER, 'ask_when_needed');
    expect(runtime.acceptCap(phone.cap(PC, USER, 'ask_always'))).toBe(true);
    expect(runtime.acceptCap(first)).toBe(false);
    expect(await runtime.handle(read)).toMatchObject({ status: 'ask' });
    expect(runtime.acceptCap(phone.cap(PC, USER, 'ask_when_needed'))).toBe(true);
    expect(await runtime.handle({ ...read, seq: 2 })).toMatchObject({ status: 'done' });
  });
});

describe('FakePcDirectory', () => {
  it('내 켜진 PC 에만 시킨다', async () => {
    const directory = new FakePcDirectory();
    const { pcId } = directory.add(USER, new FakePhone(), { level: 'ask_when_needed' });
    const send = (user: string) => directory.send(user, pcId, call({ tool: 'pc_list', input: { path: '피클' } }), { timeoutMs: 1000 });
    expect(await directory.list(USER)).toMatchObject([{ id: pcId, online: true }]);
    expect(await send(USER)).toMatchObject({ status: 'done' });
    expect(await send(randomUUID())).toEqual({ status: 'offline' });
    directory.setOnline(pcId, false);
    expect(await send(USER)).toEqual({ status: 'offline' });
  });
});

describe('실행하다 물은 요청', () => {
  const held = { folder: 'http://localhost/pay', reasons: ['local_address' as const] };
  function holding() {
    const phone = new FakePhone('시험', () => 1_000_000);
    const approved: Array<string | undefined> = [];
    const approvedFor: Array<readonly string[] | undefined> = [];
    const options = {
      pcId: PC,
      userId: USER,
      phonePublicKey: phone.publicKey,
      judge: fakeJudge,
      now: () => 1_000_000,
      execute: async (_: PcCall, context: { approved?: string; approvedFor?: readonly string[] }) => {
        approved.push(context.approved);
        approvedFor.push(context.approvedFor);
        return context.approved ? { ok: true, output: { text: '열었다' } } : { ok: false, output: { text: '' }, tainted: true, held };
      },
    };
    const entries = new Map<string, JournalEntry>();
    const journal: Journal = { get: (k) => entries.get(k), put: (k, e) => void entries.set(k, e) };
    const click = call({ tool: 'browser_click', input: { ref: 'e1' } });
    return { phone, approved, approvedFor, click, start: () => new PcRuntime({ ...options, journal }) };
  }

  it('승인을 싣고 다시 오면 그 대상을 받아 실행하고, 그 전에는 다시 실행하지 않는다', async () => {
    const { phone, approved, approvedFor, click, start } = holding();
    const runtime = start();
    const first = await runtime.handle(click);
    if (first.status !== 'ask') throw new Error(first.status);
    expect(first).toMatchObject({ tainted: true, ask: held });
    expect(await runtime.handle(click)).toEqual(first);
    const done = await runtime.handle({ ...click, approval: phone.approve(PC, click, first.ask) });
    expect(done).toMatchObject({ status: 'done', output: { text: '열었다' } });
    expect(approved).toEqual([undefined, held.folder]);
    expect(approvedFor).toEqual([undefined, held.reasons]);
  });

  it('PC 가 다시 켜져 물은 것을 잊었으면 실행하지 않는다', async () => {
    const { phone, approved, click, start } = holding();
    const first = await start().handle(click);
    if (first.status !== 'ask') throw new Error(first.status);
    expect(await start().handle({ ...click, approval: phone.approve(PC, click, first.ask) })).toMatchObject({ status: 'rejected', code: 'unknown_nonce' });
    expect(approved).toHaveLength(1);
  });
});

describe('리뷰용 가짜 실행', () => {
  const run = (command: string, signal = new AbortController().signal) => reviewExecute(call({ tool: 'pc_run', input: { command } }), { signal, tainted: false });

  it('`exit 3` 은 그 코드로 실패한다', async () => {
    expect(await run('exit 3')).toMatchObject({ ok: false, output: { exitCode: 3 } });
  });

  it('`sleep` 은 멈추면 바로 끝나고, 다른 명령은 성공한다', async () => {
    const stop = new AbortController();
    const slow = run('sleep 60', stop.signal);
    stop.abort();
    expect(await slow).toMatchObject({ ok: true });
    expect(await run('echo a')).toMatchObject({ ok: true, output: { text: '가짜 PC 에서 실행: echo a' } });
  });
});
