import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { APPROVAL_TTL_MS, type Judge, type PcCall } from '../src/index.js';
import { PcRuntime, type Execute, type Journal, type JournalEntry, type MarkStore, type Release, type TaskMarks } from '../src/runtime.js';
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

describe('바깥 글은 한 번만 묻는다', () => {
  /** 바깥 글을 읽은 일의 `pc_read`. 「필요할 때만」이라 풀리면 바로 돈다. */
  const read = (taskId: string, outside: number | undefined, seq = 1): PcCall => call({ taskId, seq, tool: 'pc_read', input: { path: `a${seq}.txt` }, tainted: true, ...(outside === undefined ? {} : { outside }) });

  function phonePc(store: { value?: Release } = {}, pcId = PC) {
    const phone = new FakePhone('시험', () => 1_000_000);
    /** `web` 으로 시작하는 파일은 읽으면 바깥 글이다. */
    const start = () => {
      const runtime = new PcRuntime({ pcId, userId: USER, phonePublicKey: phone.publicKey, judge: fakeJudge, now: () => 1_000_000, release: { get: () => store.value, put: (value) => void (store.value = value) }, execute: async (c) => ({ ok: true, output: { text: '' }, tainted: String(c.input.path).startsWith('web') }) });
      runtime.acceptCap(phone.cap(pcId, USER, 'ask_when_needed'));
      return runtime;
    };
    const press = async (runtime: PcRuntime, c: PcCall) => {
      const r = await runtime.handle(c);
      if (r.status !== 'ask') throw new Error(r.status);
      return runtime.handle({ ...c, approval: phone.approve(pcId, c, r.ask) });
    };
    return { phone, start, press, store };
  }

  it('한 번 「실행」하면 그 일과 다음 일은 수준대로 하고, 새로 읽으면 다시 묻는다', async () => {
    const { start, press } = phonePc();
    const runtime = start();
    expect(await runtime.handle(read('a', 10))).toMatchObject({ status: 'ask', ask: { reasons: ['tainted'], outside: 10 } });
    expect(await press(runtime, read('a', 10, 2))).toMatchObject({ status: 'done', read: false });
    expect(await runtime.handle(read('a', 99, 3))).toMatchObject({ status: 'done' });
    expect(await runtime.handle(read('b', 10))).toMatchObject({ status: 'done' });
    expect(await runtime.handle(read('c', 11))).toMatchObject({ status: 'ask' });
    // 허락 수준이 묻는 것은 그대로 묻는다.
    expect(await runtime.handle(call({ taskId: 'b', seq: 2, tainted: true, outside: 10, level: 'ask_always', tool: 'pc_read', input: { path: 'z' } }))).toMatchObject({ status: 'ask', ask: { reasons: ['level'] } });
  });

  it('PC 가 그 뒤에 바깥 글을 읽었으면, 서버의 번호가 옛것이어도 다음 일에서 다시 묻는다', async () => {
    const { start, press } = phonePc();
    const runtime = start();
    await press(runtime, read('a', 10));
    expect(await runtime.handle({ ...read('a', 10, 2), input: { path: 'web.html' } })).toMatchObject({ status: 'done', read: true });
    expect(await runtime.handle(read('a', 12, 3))).toMatchObject({ status: 'done' });
    expect(await runtime.handle(read('b', 10))).toMatchObject({ status: 'ask' });
  });

  it('누르지 않았거나 시간이 지났으면 계속 묻는다', async () => {
    const { phone, start } = phonePc();
    const runtime = start();
    const first = await runtime.handle(read('a', 10));
    if (first.status !== 'ask') throw new Error(first.status);
    expect(await runtime.handle(read('a', 10, 2))).toMatchObject({ status: 'ask' });
    expect(await runtime.handle({ ...read('a', 10), approval: new FakePhone().approve(PC, read('a', 10), first.ask) })).toMatchObject({ code: 'bad_signature' });
    expect(await runtime.handle(read('b', 10))).toMatchObject({ status: 'ask' });
    // 번호를 바꿔 서명한 것도 그 물음의 승인이 아니다.
    expect(await runtime.handle({ ...read('a', 10), approval: phone.approve(PC, read('a', 10), { ...first.ask, outside: 999 }) })).toMatchObject({ code: 'bad_signature' });
  });

  it('서명은 다른 일·다른 PC 에 다시 쓸 수 없다', async () => {
    const { phone, start, press } = phonePc();
    const runtime = start();
    const r = await runtime.handle(read('a', 10));
    if (r.status !== 'ask') throw new Error(r.status);
    const approval = phone.approve(PC, read('a', 10), r.ask);
    expect(await runtime.handle({ ...read('b', 10), approval })).toMatchObject({ code: 'unknown_nonce' });
    // 다시 켜진 PC 는 준 난수를 모른다.
    expect(await start().handle({ ...read('a', 10), approval })).toMatchObject({ code: 'unknown_nonce' });
    await press(runtime, read('a', 10, 2));
    const other = phonePc(phonePc().store, randomUUID());
    other.store.value = { pcId: PC, reads: 0, upTo: { outside: 10, reads: 0 } };
    expect(await other.start().handle(read('b', 10))).toMatchObject({ status: 'ask' });
  });

  it('함께 뜬 두 카드는 둘째 「실행」도 그 일을 푼다', async () => {
    const { phone, start } = phonePc();
    const runtime = start();
    const ask = async (c: PcCall) => {
      const r = await runtime.handle(c);
      if (r.status !== 'ask') throw new Error(r.status);
      return { ...c, approval: phone.approve(PC, c, r.ask) };
    };
    const a = await ask(read('a', 10));
    const b = await ask(read('b', 10));
    await runtime.handle(a);
    expect(await runtime.handle(b)).toMatchObject({ status: 'done' });
    expect(await runtime.handle({ ...read('b', 10, 2), input: { path: 'web.html' } })).toMatchObject({ status: 'done', read: true });
    expect(await runtime.handle(read('b', 12, 3))).toMatchObject({ status: 'done' });
  });

  it('맞지 않는 승인이 실린 바로 도는 부름은 허락받은 것으로 치지 않는다', async () => {
    const seen: unknown[] = [];
    const runtime = new PcRuntime({ pcId: PC, userId: USER, phonePublicKey: new FakePhone().publicKey, judge: () => ({ kind: 'run' }), now: () => 1_000_000, execute: async (_c, context) => (seen.push(context.approved), { ok: true, output: { text: '' } }) });
    runtime.acceptCap(new FakePhone().cap(PC, USER, 'ask_when_needed'));
    await runtime.handle({ ...read('a', undefined), approval: { nonce: 'x', signature: 'junk' } });
    expect(seen.filter(Boolean)).toEqual([]);
  });

  it('PC 시각보다 한참 앞선 번호는 풀지 않는다', async () => {
    const { start, press, store } = phonePc();
    const runtime = start();
    const far = 1_000_000 + 11 * 60_000;
    await press(runtime, read('a', far));
    expect(store.value?.upTo).toBeUndefined();
    expect(await runtime.handle(read('b', 1_000_000))).toMatchObject({ status: 'ask' });
    // 앞선 번호가 이미 적혀 있어도 풀린 것으로 보지 않는다.
    store.value = { pcId: PC, reads: 0, upTo: { outside: far, reads: 0 } };
    expect(await runtime.handle(read('b', 1_000_000, 2))).toMatchObject({ status: 'ask' });
  });

  it('PC 와 서버의 시계가 몇 분 어긋나도 한 번만 묻는다', async () => {
    const { start, press } = phonePc();
    const runtime = start();
    const ahead = 1_000_000 + 5 * 60_000;
    expect(await press(runtime, read('a', ahead))).toMatchObject({ status: 'done' });
    expect(await runtime.handle(read('b', ahead))).toMatchObject({ status: 'done' });
  });

  it('옛 앱의 서명은 명령만 승인하고 아무것도 풀지 않는다', async () => {
    const { phone, start } = phonePc();
    const runtime = start();
    const r = await runtime.handle(read('a', 10));
    if (r.status !== 'ask') throw new Error(r.status);
    const old = { ...r.ask, outside: undefined as unknown as number };
    expect(await runtime.handle({ ...read('a', 10), approval: phone.approve(PC, read('a', 10), old) })).toMatchObject({ status: 'done' });
    expect(await runtime.handle(read('a', 10, 2))).toMatchObject({ status: 'ask' });
  });

  it('다시 켜져도 푼 것은 그대로이고, 기록이 없으면 묻는다', async () => {
    const { start, press, store } = phonePc();
    await press(start(), read('a', 10));
    expect(await start().handle(read('b', 10))).toMatchObject({ status: 'done' });
    delete store.value;
    expect(await start().handle(read('c', 10))).toMatchObject({ status: 'ask' });
  });

  it('번호가 없는 요청(옛 서버, 전화에서 온 일)은 풀지 않는다', async () => {
    const { start, press } = phonePc();
    const runtime = start();
    await press(runtime, read('a', 10));
    const bare = await runtime.handle(read('a', undefined, 2));
    expect(bare).toMatchObject({ status: 'ask' });
    expect(bare.status === 'ask' && bare.ask.outside).toBeUndefined();
  });
});

describe('내 탭', () => {
  const targets = [{ tab: 3, title: '받은 편지함', url: 'https://mail.example.com/inbox' }];
  const close = call({ tool: 'browser_close_tabs', input: { tabs: [{ tab: 3 }] } });
  const runtimeWith = (judge: Judge, execute: Execute = async () => ({ ok: true, output: { text: '' } })) => {
    const phone = new FakePhone('시험', () => 1_000_000);
    const runtime = new PcRuntime({ pcId: PC, userId: USER, phonePublicKey: phone.publicKey, judge, execute, now: () => 1_000_000 });
    return { phone, runtime };
  };

  it('카드의 대상까지 서명해야 실행한다', async () => {
    const { phone, runtime } = runtimeWith(() => ({ kind: 'ask', reasons: ['close_tabs'], folder: '', targets }));
    const r = await runtime.handle(close);
    if (r.status !== 'ask') throw new Error(r.status);
    expect(r.ask.targets).toEqual(targets);
    // 옛 앱은 대상 없이, 뚫린 서버는 다른 제목으로 서명받는다.
    for (const shown of [undefined, [{ ...targets[0]!, title: '광고' }]]) {
      expect(await runtime.handle({ ...close, approval: phone.approve(PC, close, { ...r.ask, targets: shown! }) })).toMatchObject({ code: 'bad_signature' });
    }
    expect(await runtime.handle({ ...close, approval: phone.approve(PC, close, r.ask) })).toMatchObject({ status: 'done' });
  });

  it('물은 뒤에 그 탭이 다른 출처로 갔으면 그 승인으로 읽지 않는다', async () => {
    let now = targets;
    const got: unknown[] = [];
    const { phone, runtime } = runtimeWith(
      () => ({ kind: 'ask', reasons: ['use_tab'], folder: '', targets: now }),
      async (_, context) => (got.push(context.approvedTargets), { ok: true, output: { text: '' } }),
    );
    const read = (seq: number) => call({ seq, tool: 'browser_read', input: {} });
    const asked = async (seq: number) => {
      now = targets;
      const r = await runtime.handle(read(seq));
      if (r.status !== 'ask') throw new Error(r.status);
      return phone.approve(PC, read(seq), r.ask);
    };
    const first = await asked(1);
    now = [{ ...targets[0]!, url: 'https://bank.example.com/' }];
    expect(await runtime.handle({ ...read(1), approval: first })).toMatchObject({ code: 'unknown_nonce' });
    const second = await asked(2);
    now = [{ ...targets[0]!, title: '새 메일 1', url: 'https://mail.example.com/sent' }];
    expect(await runtime.handle({ ...read(2), approval: second })).toMatchObject({ status: 'done' });
    expect(got).toEqual([targets]);
  });

  it('제목·주소만 본 일은 그 일에서 묻고, 다음 일은 번호 0 이면 묻지 않는다', async () => {
    const seen: boolean[] = [];
    const { runtime } = runtimeWith(
      ({ tainted, released }) => (seen.push(tainted && !released), { kind: 'run' }),
      async () => ({ ok: true, output: { text: '' }, tainted: true, read: false }),
    );
    const list = (taskId: string, seq: number, outside?: number) => call({ taskId, seq, tool: 'browser_tabs', input: {}, tainted: seq > 1 || taskId !== 't1', ...(outside === undefined ? {} : { outside }) });
    expect(await runtime.handle(list('t1', 1))).toMatchObject({ tainted: true, read: false });
    await runtime.handle(list('t1', 2, 0));
    await runtime.handle(list('t2', 3, 0));
    expect(seen).toEqual([false, true, false]);
  });

  it('PC 가 새로 읽은 것이 있으면 번호 0 도 묻는다', async () => {
    const seen: boolean[] = [];
    const { runtime } = runtimeWith(
      ({ tainted, released }) => (seen.push(tainted && !released), { kind: 'run' }),
      async () => ({ ok: true, output: { text: '' }, tainted: true, tabRead: true }),
    );
    await runtime.handle(call({ tool: 'browser_read', input: {} }));
    await runtime.handle(call({ taskId: 't2', tool: 'browser_read', input: {}, tainted: true, outside: 0 }));
    expect(seen).toEqual([false, true]);
  });

  it('「내 탭 읽음」은 그 일의 다음 판정에만 넘긴다', async () => {
    const seen: (boolean | undefined)[] = [];
    const { runtime } = runtimeWith(
      ({ tabRead }) => (seen.push(tabRead), { kind: 'run' }),
      async () => ({ ok: true, output: { text: '' }, tainted: true, tabRead: true }),
    );
    const first = await runtime.handle(call({ tool: 'browser_read', input: {} }));
    expect(first.pcRead).toBeUndefined();
    await runtime.handle(call({ seq: 2, tool: 'browser_read', input: {} }));
    await runtime.handle(call({ taskId: 't2', tool: 'browser_read', input: {} }));
    expect(seen).toEqual([false, true, false]);
  });
});

describe('일 끝내기와 멈추기', () => {
  const runtimeWith = (execute: Execute) => {
    const released: string[] = [];
    const runtime = new PcRuntime({ pcId: PC, userId: USER, phonePublicKey: new FakePhone().publicKey, judge: () => ({ kind: 'run' }), execute, onRelease: (taskId) => void released.push(taskId) });
    return { runtime, released };
  };

  it('서버가 풀어 주라고 한 일을 알린다', () => {
    const { runtime, released } = runtimeWith(async () => ({ ok: true, output: { text: '' } }));
    runtime.endTask('t1');
    expect(released).toEqual(['t1']);
  });

  it('PC 에서 멈춘 일은 그 뒤의 요청을 실행하지 않는다', async () => {
    let runs = 0;
    const { runtime } = runtimeWith(async () => (runs++, { ok: true, output: { text: '' } }));
    runtime.halt('t1');
    expect(await runtime.handle(call())).toMatchObject({ status: 'rejected', code: 'stopped' });
    expect(await runtime.handle(call({ taskId: 't2' }))).toMatchObject({ status: 'done' });
    expect(runs).toBe(1);
  });

  it('「지금 멈추기」는 도는 요청의 일을 멈추고 알린다', async () => {
    let started = (): void => {};
    const running = new Promise<void>((r) => (started = r));
    const { runtime } = runtimeWith(async (_call, { signal }) => {
      started();
      await new Promise<void>((r) => signal.addEventListener('abort', () => r()));
      return { ok: false, output: { text: '' } };
    });
    const told: string[] = [];
    runtime.onHalted((taskId) => void told.push(taskId));
    const first = runtime.handle(call());
    await running;
    runtime.stopAll();
    expect(await first).toMatchObject({ status: 'rejected', code: 'stopped' });
    expect(await runtime.handle(call({ seq: 2 }))).toMatchObject({ status: 'rejected', code: 'stopped' });
    expect(told).toEqual(['t1']);
    // 접속이 없던 사이에 멈춘 일도 나중에 듣는다.
    const late: string[] = [];
    runtime.onHalted((taskId) => void late.push(taskId));
    expect(late).toEqual(['t1']);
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

describe('명령에 넣는 비밀 값', () => {
  const VALUE = 'fake-token/+ 9';
  const input = { command: 'deploy', explain: '올려요', secrets: [{ name: '배포 토큰', env: 'DEPLOY_TOKEN' }] };
  const run = (over: Partial<PcCall> = {}) => call({ tool: 'pc_run', input, ...over });
  const echoed = () => [VALUE, Buffer.from(VALUE).toString('base64'), Buffer.from(`user:${VALUE}`).toString('base64'), encodeURIComponent(VALUE), Buffer.from(VALUE).toString('hex')];

  function make(marks?: MarkStore) {
    const phone = new FakePhone();
    const got: unknown[] = [];
    const execute: Execute = async (c) => {
      got.push(c.env);
      return { ok: true, output: { text: echoed().join(' '), image: { mime: 'image/png', data: 'AAAA' }, file: { name: 'a', mime: 'text/plain', data: 'AAAA' } } };
    };
    const runtime = new PcRuntime({ pcId: PC, userId: USER, phonePublicKey: phone.publicKey, judge: () => ({ kind: 'run' }), execute, ...(marks ? { marks } : {}) });
    const approve = async (c: PcCall) => {
      const r = await runtime.handle(c);
      if (r.status !== 'ask') throw new Error(r.status);
      expect(r.ask.reasons).toContain('secrets');
      return phone.approve(PC, c, r.ask);
    };
    return { phone, runtime, approve, got };
  }

  it('판정이 「바로」여도 묻고, 값은 승인과 함께 받아 실행에만 주며, 결과에서 가린다', async () => {
    const { runtime, approve, got } = make();
    const c = run();
    const approval = await approve(c);
    expect(got).toEqual([]);
    const done = await runtime.handle({ ...c, approval, env: { DEPLOY_TOKEN: VALUE } });
    expect(got).toEqual([{ DEPLOY_TOKEN: VALUE }]);
    expect(done).toMatchObject({ status: 'done', ok: true });
    const text = JSON.stringify(done);
    for (const form of echoed()) expect(text).not.toContain(form);
    expect(text).not.toContain('AAAA');
    // 뒤의 다른 도구의 결과에도 같은 가림이 걸리고, 파일 보내기는 하지 않는다.
    const read = await runtime.handle(call({ seq: 2, tool: 'pc_read', input: { path: '피클\\out.txt' } }));
    expect(JSON.stringify(read)).not.toContain(VALUE);
    expect(await runtime.handle(call({ seq: 3, tool: 'pc_send_file', input: { path: '피클\\out.txt' } }))).toMatchObject({ status: 'blocked' });
  });

  it('바깥 글을 읽은 일, 값이 없는 승인, 값을 잊은 뒤에는 실행하지 않는다', async () => {
    const saved = new Map<string, TaskMarks>();
    const marks: MarkStore = { get: (id) => saved.get(id) ?? { tainted: false, pcRead: false }, add: (id, m) => void saved.set(id, { ...saved.get(id), ...m }) };
    const { runtime, approve, got } = make(marks);
    expect(await runtime.handle(run({ taskId: 'outside', tainted: true }))).toMatchObject({ status: 'blocked' });
    const bare = run();
    expect(await runtime.handle({ ...bare, approval: await approve(bare) })).toMatchObject({ status: 'blocked' });
    const c = run({ seq: 2 });
    await runtime.handle({ ...c, approval: await approve(c), env: { DEPLOY_TOKEN: VALUE } });
    expect(got).toHaveLength(1);
    const restarted = make(marks).runtime;
    expect(await restarted.handle(call({ seq: 3, tool: 'pc_read', input: { path: '피클\\out.txt' } }))).toMatchObject({ status: 'blocked' });
  });
});
