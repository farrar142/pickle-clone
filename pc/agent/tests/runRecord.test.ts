// `pc_run` 이 쓴 파일의 오염 기록(명세 08 §10). 구문 나무를 손으로 적어 PowerShell 없이 돈다.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PcCall } from '@pickle/pc-protocol';
import { afterAll, describe, expect, it } from 'vitest';
import { createRunExecutor, type Lookup, type ParsedCommand, type PolicyPlaces } from '../src/index.js';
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
