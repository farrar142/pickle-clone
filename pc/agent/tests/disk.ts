import { mkdtempSync, rmSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import type { PcCall, PcInput, PcToolName } from '@pickle/pc-protocol';
import { AgentState, createFileExecutor, type FileExecutorDeps } from '../src/index.js';

export const tempDir = (): { path: string; remove: () => void } => {
  const path = mkdtempSync(join(tmpdir(), 'pc-files-'));
  return { path, remove: () => rmSync(path, { recursive: true, force: true }) };
};

/** 운영체제의 진짜 파일 위에서 도는 실행기. 링크·드라이브 해석은 윈도우 시험이 따로 본다. */
export function harness(extra: Partial<FileExecutorDeps> = {}) {
  const dir = tempDir();
  const root = join(dir.path, 'files');
  const state = new AgentState(join(dir.path, 'state'));
  const resolveInput: FileExecutorDeps['resolve'] = async (input) => {
    const path = resolve(root, input);
    const found = await lstat(path, { bigint: true }).catch(() => null);
    const kind = !found ? 'missing' : found.isDirectory() ? 'dir' : 'file';
    return { kind: 'target', path, facts: { real: path, kind, links: kind === 'file' ? Number(found!.nlink) : 1, ...(found ? { id: `${found.dev}:${found.ino}` } : {}) } };
  };
  const execute = createFileExecutor({
    resolve: resolveInput,
    isProtected: (path) => basename(path) === '.ssh' || path.endsWith('.pem'),
    downloaded: async (path) => path.includes('download'),
    info: async (kind) => `${kind}\n`.repeat(600),
    state,
    ...extra,
  });
  let seq = 0;
  const run = (tool: PcToolName, input: PcInput, { tainted = false, taskId = 't', signal = new AbortController().signal } = {}) => {
    const call: PcCall = { id: 'c', taskId, seq: ++seq, tool, input, level: 'ask_when_needed', tainted };
    return execute(call, { signal, tainted });
  };
  return { root, state, run, resolve: resolveInput, remove: dir.remove };
}
