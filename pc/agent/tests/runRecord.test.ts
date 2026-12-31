// `pc_run` 이 쓴 파일의 오염 기록(명세 08 §10). 구문 나무를 손으로 적어 PowerShell 없이 돈다.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PC_LIMITS, type PcCall } from '@pickle/pc-protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { analyzeCommand, createRunExecutor, type Lookup, type ParsedCommand, type PolicyPlaces } from '../src/index.js';
import { movedFiles, RECORD_FILES } from '../src/command/record.js';
import { AgentState } from '../src/state/agentState.js';

const places: PolicyPlaces = { home: 'C:\\Users\\fake', pickle: 'C:\\Users\\fake\\피클', program: 'C:\\Users\\fake\\AppData\\Local\\Pickle' };
const SOURCE = 'C:\\Users\\fake\\Downloads\\a.txt';
const COPY = `${places.pickle}\\copy.txt`;
const lookup: Lookup = async (path) => ({ kind: 'facts', facts: { real: path, kind: path === SOURCE ? 'file' : path === places.pickle ? 'dir' : 'missing', links: 1 } });
const str = (v: string) => ({ t: 'str' as const, v, quoted: true });
const command = (name: string, ...args: ReturnType<typeof str>[]) => ({ t: 'command', op: 'none', name, start: 0, end: name.length, args, redirects: [] });
const pipeline = (...elements: unknown[]) => ({ errors: 0, literals: [], statements: [{ t: 'pipeline', elements }] }) as unknown as ParsedCommand;

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

async function ran(parsed: ParsedCommand, downloaded: boolean) {
  const dir = mkdtempSync(join(tmpdir(), 'pickle-run-'));
  dirs.push(dir);
  const state = new AgentState(dir);
  const execute = createRunExecutor({
    places,
    lookup,
    systemRoot: 'C:\\Windows',
    parse: async () => parsed,
    state,
    downloaded: async (p) => downloaded && p === SOURCE,
    run: async () => ({ code: 0, stdout: Buffer.alloc(0), output: Buffer.alloc(0), truncated: false, timedOut: false }),
  });
  const result = await execute({ taskId: 't', seq: 1, tool: 'pc_run', input: { command: 'x' } } as unknown as PcCall, { signal: new AbortController().signal, tainted: false });
  return { result, recorded: state.isTainted(COPY, Buffer.alloc(0)) };
}

describe('pc_run 의 오염 기록', () => {
  const rewritten = pipeline(command('Get-Content', str(SOURCE)), command('Out-File', str('copy.txt')));
  const copied = pipeline(command('Copy-Item', str(SOURCE), str('copy.txt')));

  it('깨끗한 일이 이번에 바깥 글을 읽어 적은 파일도 기록한다', async () => {
    expect(await ran(rewritten, true)).toMatchObject({ result: { tainted: true }, recorded: true });
  });

  it('바깥에서 온 파일을 복사하면 새 이름에 기록만 따라간다', async () => {
    expect(await ran(copied, true)).toMatchObject({ result: { tainted: false }, recorded: true });
  });

  it('바깥 글이 없으면 기록하지 않는다', async () => {
    expect((await ran(rewritten, false)).recorded).toBe(false);
    expect((await ran(copied, false)).recorded).toBe(false);
  });
});

describe('분류하지 못한 명령·옮기기의 기록(실제 폴더)', () => {
  const temp = () => {
    const d = mkdtempSync(join(tmpdir(), 'pickle-work-'));
    dirs.push(d);
    return d;
  };
  const disk: Lookup = async (path) => {
    const s = await stat(path).catch(() => null);
    return { kind: 'facts', facts: { real: path, kind: !s ? 'missing' : s.isDirectory() ? 'dir' : 'file', links: 1 } };
  };
  const unknown = pipeline(command('Invoke-WebRequest', str('http://example.test/a')));
  const executor = (work: string, state: AgentState, parsed: ParsedCommand, run: () => Promise<void>) =>
    createRunExecutor({
      places: { home: work, pickle: work, program: join(temp(), 'program') },
      lookup: disk,
      systemRoot: 'C:\\Windows',
      parse: async () => parsed,
      state,
      downloaded: async () => false,
      run: async () => (await run(), { code: 0, stdout: Buffer.alloc(0), output: Buffer.alloc(0), truncated: false, timedOut: false }),
    });
  const call = { taskId: 't', seq: 1, tool: 'pc_run', input: { command: 'x' }, approval: { nonce: 'n', signature: 's' } } as unknown as PcCall;
  const context = (signal = new AbortController().signal) => ({ signal, tainted: false, approved: 'ok' });

  it('새로 생기거나 바뀐 파일만 기록한다', async () => {
    const work = temp();
    writeFileSync(join(work, 'old.txt'), 'old');
    writeFileSync(join(work, 'edited.txt'), 'before');
    const state = new AgentState(temp());
    await executor(work, state, unknown, async () => {
      mkdirSync(join(work, 'sub'));
      writeFileSync(join(work, 'sub', 'new.txt'), 'outside');
      writeFileSync(join(work, 'edited.txt'), 'after, longer');
    })(call, context());
    expect(['sub/new.txt', 'edited.txt', 'old.txt'].map((n) => state.isTainted(join(work, n), Buffer.alloc(0)))).toEqual([true, true, false]);
    expect(state.isTainted(join(temp(), 'copy'), Buffer.from('outside'))).toBe(true);
  });

  it('도는 중에 프로그램이 죽어도 만든 파일은 기록된 것으로 본다', async () => {
    const work = temp();
    const stateDir = temp();
    let started = (): void => {};
    const running = new Promise<void>((resolve) => (started = resolve));
    void executor(work, new AgentState(stateDir), unknown, () => {
      writeFileSync(join(work, 'half.txt'), 'x');
      started();
      return new Promise(() => {});
    })(call, context());
    await running;
    expect(new AgentState(stateDir).isTainted(join(work, 'half.txt'), Buffer.alloc(0))).toBe(true);
  });

  it('한도를 넘게 바뀌면 폴더째 남는다', async () => {
    const work = temp();
    const state = new AgentState(temp());
    await executor(work, state, unknown, async () => {
      for (let i = 0; i <= RECORD_FILES; i++) writeFileSync(join(work, `${i}.txt`), '');
    })(call, context());
    writeFileSync(join(work, 'later.txt'), '');
    expect(state.isTainted(join(work, 'later.txt'), Buffer.alloc(0))).toBe(true);
  });

  it('큰 파일이 든 폴더를 옮기거나 이름을 바꿔도 기록이 따라간다', async () => {
    const work = temp();
    const [from, to] = [join(work, 'from'), join(work, 'to')];
    mkdirSync(from);
    const big = join(from, 'big.bin');
    writeFileSync(big, Buffer.alloc(PC_LIMITS.fileBytes + 1));
    writeFileSync(join(from, 'clean.txt'), 'mine');
    const state = new AgentState(temp());
    state.recordTainted(big, Buffer.alloc(0));
    expect(await movedFiles(state, { from, to }, false)).toEqual([join(to, 'big.bin')]);
    expect((await movedFiles(state, { from, to }, true)).sort()).toEqual([join(to, 'big.bin'), join(to, 'clean.txt')]);
  });

  it('폴더 옮기기·이름 바꾸기는 새 자리를 알아낸다', async () => {
    const dirLookup: Lookup = async (path) => ({ kind: 'facts', facts: { real: path, kind: path.endsWith('from') || path === places.pickle ? 'dir' : 'missing', links: 1 } });
    for (const name of ['Move-Item', 'Rename-Item', 'Copy-Item']) {
      const found = await analyzeCommand('x', undefined, { places, lookup: dirLookup, systemRoot: 'C:\\Windows', parse: async () => pipeline(command(name, str('from'), str('to'))) });
      expect(found).toMatchObject({ moves: [{ from: `${places.pickle}\\from`, to: `${places.pickle}\\to` }], reasons: ['unclassified'] });
    }
  });

  it('띄우지 않고 나가거나 띄우지 못하면 뒤에 만든 파일은 바깥 글이 아니다', async () => {
    const work = temp();
    const abort = new AbortController();
    class Stopping extends AgentState {
      override recordTaintedTree(folder: string, since: number) {
        abort.abort();
        return super.recordTaintedTree(folder, since);
      }
    }
    const stopped = new Stopping(temp());
    expect(await executor(work, stopped, unknown, async () => {})(call, context(abort.signal))).toMatchObject({ ok: false });
    writeFileSync(join(work, 'mine.txt'), 'x');
    expect(stopped.isTainted(join(work, 'mine.txt'), Buffer.alloc(0))).toBe(false);

    const failed = new AgentState(temp());
    await expect(executor(work, failed, unknown, async () => Promise.reject(new Error('spawn')))(call, context())).rejects.toThrow('spawn');
    writeFileSync(join(work, 'later.txt'), 'x');
    expect(failed.isTainted(join(work, 'later.txt'), Buffer.alloc(0))).toBe(false);
  });

  it('확인한 승인이 없으면 승인 자리가 채워져 와도 띄우지 않는다', async () => {
    let spawned = 0;
    const work = temp();
    const execute = executor(work, new AgentState(temp()), unknown, async () => void spawned++);
    expect(await execute(call, { signal: new AbortController().signal, tainted: false })).toMatchObject({ ok: false });
    expect(spawned).toBe(0);
  });

  it('가르는 동안 멈췄으면 띄우지 않는다', async () => {
    const abort = new AbortController();
    let spawned = 0;
    const execute = createRunExecutor({ places, lookup, systemRoot: 'C:\\Windows', parse: async () => (abort.abort(), pipeline(command('Get-Date'))), state: new AgentState(temp()), downloaded: async () => false, run: async () => (spawned++, { code: 0, stdout: Buffer.alloc(0), output: Buffer.alloc(0), truncated: false, timedOut: false }) });
    expect(await execute(call, context(abort.signal))).toMatchObject({ ok: false });
    expect(spawned).toBe(0);
  });
});

it('비밀 값은 명령의 환경 변수로만 넣고, 출력을 자르기 전에 가린다', async () => {
  let env: NodeJS.ProcessEnv | undefined;
  let script = '';
  const execute = createRunExecutor({
    places,
    lookup,
    systemRoot: 'C:\\Windows',
    parse: async () => pipeline(command('deploy')),
    state: new AgentState(mkdtempSync(join(tmpdir(), 'pickle-run-'))),
    downloaded: async () => false,
    run: async (text, o) => ((script = text), (env = o.env), { code: 0, stdout: Buffer.alloc(0), output: Buffer.from('x'.repeat(9_995) + 'fake-secret' + 'y'.repeat(30_000)), truncated: false, timedOut: false }),
  });
  const result = await execute({ taskId: 't', seq: 1, tool: 'pc_run', input: { command: 'deploy' }, env: { DEPLOY_TOKEN: 'fake-secret' } } as unknown as PcCall, { signal: new AbortController().signal, tainted: false, approved: 'ok', mask: (t) => t.replaceAll('fake-secret', '[가림]') });
  expect(env?.DEPLOY_TOKEN).toBe('fake-secret');
  expect(script).toBe('deploy');
  expect(result.output.text).not.toContain('fake-');
});
