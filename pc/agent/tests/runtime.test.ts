// 판정·실행을 `PcRuntime` 에 끼운 것: 폰 서명·만료·되풀이·다른 PC, 상한, 표시, 중복.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Judge, PcCall, PcInput, PcResult, PcToolName } from '@pickle/pc-protocol';
import { PcRuntime } from '@pickle/pc-protocol/agent';
import { FakePhone } from '@pickle/pc-protocol/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { harness } from './disk.js';

const PC = 'pc-1';
const USER = 'user-1';
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((c) => c()));

/** 지우기·쓰기는 묻고 읽기는 「매번」에서 묻는 작은 판정. 표 자체는 `judge.test.ts` 가 본다. */
function setup({ folder = (): string => 'C:\\x' } = {}) {
  const h = harness();
  cleanups.push(h.remove);
  mkdirSync(h.root, { recursive: true });
  writeFileSync(join(h.root, 'a.txt'), 'hello');
  let now = 1_000_000;
  const phone = new FakePhone('시험', () => now);
  const levels: string[] = [];
  const judge: Judge = ({ tool, level }) => {
    levels.push(level);
    return tool === 'pc_delete' || (tool === 'pc_read' && level === 'ask_always') ? { kind: 'ask', reasons: ['delete'], folder: folder() } : { kind: 'run' };
  };
  let runs = 0;
  const make = (pcId = PC) =>
    new PcRuntime({
      pcId,
      userId: USER,
      phonePublicKey: phone.publicKey,
      judge,
      execute: async (call, context) => {
        runs++;
        const result = await harness({ resolve: h.resolve, state: h.state }).run(call.tool, call.input, { taskId: call.taskId, tainted: context.tainted });
        return result;
      },
      journal: h.state.journal,
      marks: h.state.marks,
      now: () => now,
    });
  let seq = 0;
  const call = (tool: PcToolName, input: PcInput, extra: Partial<PcCall> = {}): PcCall => ({ id: `c${++seq}`, taskId: 't', seq, tool, input, level: 'ask_when_needed', tainted: false, ...extra });
  return { h, phone, make, call, levels, runs: () => runs, pass: (ms: number) => (now += ms) };
}

const asked = (r: PcResult) => {
  if (r.status !== 'ask') throw new Error(`물음이 아니다: ${r.status}`);
  return r.ask;
};

describe('폰 서명이 있어야 실행', () => {
  it('서명한 그 요청만, 한 번', async () => {
    const { make, call, phone, runs } = setup();
    const runtime = make();
    const request = call('pc_delete', { path: 'a.txt' });
    const ask = asked(await runtime.handle(request));
    expect(runs()).toBe(0);
    const approval = phone.approve(PC, request, ask);
    expect(await runtime.handle({ ...request, approval })).toMatchObject({ status: 'done', ok: true });
    // 같은 요청이 다시 오면 저장한 결과를 준다.
    expect(await runtime.handle({ ...request, approval })).toMatchObject({ status: 'done', ok: true });
    expect(runs()).toBe(1);
    // 쓴 난수는 다른 순번에 쓸 수 없다.
    expect(await runtime.handle({ ...call('pc_delete', { path: 'a.txt' }), approval })).toMatchObject({ status: 'rejected', code: 'unknown_nonce' });
  });

  it('다른 입력·다른 PC·틀린 서명·만료는 실행하지 않는다', async () => {
    const { make, call, phone, runs, pass } = setup();
    const runtime = make();
    const request = call('pc_delete', { path: 'a.txt' });
    const ask = asked(await runtime.handle(request));
    const tampered = phone.approve(PC, { ...request, input: { path: 'b.txt' } }, ask);
    expect(await runtime.handle({ ...request, approval: tampered })).toMatchObject({ code: 'bad_signature' });
    expect(await runtime.handle({ ...request, input: { path: 'b.txt' }, approval: tampered })).toMatchObject({ code: 'unknown_nonce' });
    expect(await runtime.handle({ ...request, approval: phone.approve('pc-2', request, ask) })).toMatchObject({ code: 'bad_signature' });
    expect(await make('pc-2').handle({ ...request, approval: phone.approve(PC, request, ask) })).toMatchObject({ code: 'unknown_nonce' });
    const approval = phone.approve(PC, request, ask);
    pass(10 * 60 * 1000);
    expect(await runtime.handle({ ...request, approval })).toMatchObject({ code: 'expired' });
    expect(runs()).toBe(0);
  });

  it('물은 뒤에 대상 폴더가 달라졌으면 그 승인이 아니다', async () => {
    let folder = 'C:\\a';
    const { make, call, phone, runs } = setup({ folder: () => folder });
    const runtime = make();
    const request = call('pc_delete', { path: 'a.txt' });
    const approval = phone.approve(PC, request, asked(await runtime.handle(request)));
    folder = 'C:\\b';
    expect(await runtime.handle({ ...request, approval })).toMatchObject({ status: 'rejected' });
    expect(runs()).toBe(0);
  });

  it('수준은 폰 상한·PC 고정 상한·서버 가운데 낮은 것', async () => {
    const { make, call, phone, levels, pass } = setup();
    const runtime = make();
    const read = () => runtime.handle(call('pc_read', { path: 'a.txt' }));
    expect((await read()).status).toBe('ask'); // 상한이 없으면 「매번」
    runtime.acceptCap(phone.cap(PC, USER, 'ask_when_needed'));
    expect((await read()).status).toBe('done');
    runtime.fixed = 'ask_irreversible';
    await read();
    pass(31 * 86_400_000);
    await read();
    expect(levels).toEqual(['ask_always', 'ask_when_needed', 'ask_irreversible', 'ask_always']);
  });
});

describe('표시와 중복', () => {
  it('한번 켜진 오염·「PC 파일 읽음」은 그 일의 모든 응답에 실린다', async () => {
    const { make, call, phone } = setup();
    const runtime = make();
    runtime.acceptCap(phone.cap(PC, USER, 'ask_when_needed'));
    expect(await runtime.handle(call('pc_info', { kind: 'system' }))).not.toHaveProperty('pcRead');
    expect(await runtime.handle(call('pc_read', { path: 'a.txt' }, { tainted: true }))).toMatchObject({ tainted: true, pcRead: true });
    // 서버가 잊어도, PC 가 다시 켜져도 남는다.
    const again = make();
    expect(await again.handle(call('pc_info', { kind: 'system' }))).toMatchObject({ tainted: true, pcRead: true });
    expect(await again.handle(call('pc_info', { kind: 'system' }, { taskId: 'other' }))).toMatchObject({ tainted: false });
  });

  it('시작만 남은 요청은 다시 실행하지 않는다', async () => {
    const { h, make, call, runs } = setup();
    const request = call('pc_write', { path: 'n.txt', content: 'x' });
    await make().handle(request);
    const started = h.state.journal.get(`t:${request.seq}`)!;
    h.state.journal.put(`t:${request.seq}`, { fingerprint: started.fingerprint });
    expect(await make().handle(request)).toMatchObject({ status: 'unknown' });
    expect(await make().handle({ ...request, input: { path: 'n.txt', content: 'y' } })).toMatchObject({ code: 'seq_mismatch' });
    expect(runs()).toBe(1);
  });

  it('판정이 터지면 실행하지 않는다', async () => {
    const { phone, call } = setup();
    const runtime = new PcRuntime({ pcId: PC, userId: USER, phonePublicKey: phone.publicKey, judge: () => Promise.reject(new Error('x')), execute: () => Promise.reject(new Error('안 불린다')) });
    expect(await runtime.handle(call('pc_read', { path: 'a' }))).toMatchObject({ status: 'blocked' });
  });
});
