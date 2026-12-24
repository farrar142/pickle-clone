// `pc_run` 이 쓰거나 옮기는 파일의 오염 기록(명세 08 §10).
import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { PC_LIMITS } from '@pickle/pc-protocol';
import type { AgentState } from '../state/agentState.js';

/** 분류하지 못한 명령의 작업 폴더를 앞뒤로 훑는 한도(파일·폴더 수). 넘으면 폴더째 기록한다. */
export const SNAPSHOT_ENTRIES = 10_000;
/** 옮기는 폴더 안을 하나씩 보는 한도. 파일마다 내용도 읽는다. */
export const MOVE_ENTRIES = 1_000;
/** 파일마다 기록을 남기는 한도. 넘으면 폴더째 기록한다. */
export const RECORD_FILES = 500;

/**
 * 폴더 아래 파일과 그 모양(크기·시각). 한도를 넘었거나 폴더를 못 열면 null.
 * 링크·정션은 따라가지 않고, 못 여는 아래 폴더는 건너뛴다.
 */
export async function listFiles(folder: string, limit: number): Promise<Map<string, string> | null> {
  const files = new Map<string, string>();
  const folders = [folder];
  let count = 0;
  for (let dir = folders.pop(); dir !== undefined; dir = folders.pop()) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
    if (!entries) {
      if (dir === folder) return null;
      continue;
    }
    count += entries.length;
    if (count > limit) return null;
    await Promise.all(
      entries.map(async (e) => {
        const path = join(dir, e.name);
        if (e.isDirectory()) folders.push(path);
        else if (e.isFile()) {
          const s = await lstat(path).catch(() => null);
          if (s) files.set(path, `${s.size}:${s.mtimeMs}:${s.ctimeMs}`);
        }
      }),
    );
  }
  return files;
}

/** 큰 파일은 내용 해시 없이 경로만 본다. */
export const content = async (path: string): Promise<Buffer> =>
  (await stat(path).then((s) => s.size <= PC_LIMITS.fileBytes, () => false)) ? readFile(path).catch(() => Buffer.alloc(0)) : Buffer.alloc(0);

export async function record(state: AgentState, paths: Iterable<string>): Promise<void> {
  for (const path of paths) state.recordTainted(path, await content(path));
}

/**
 * 폴더를 옮기거나 복사하기 전에, 새 자리에 적을 경로를 고른다. `all` 이면 모두, 아니면 기록된 파일만.
 * 하나씩 볼 수 없이 크면 새 자리를 통째로 적고 빈 목록을 돌려준다.
 */
export async function movedFiles(state: AgentState, { from, to }: { from: string; to: string }, all: boolean): Promise<string[]> {
  const files = await listFiles(from, MOVE_ENTRIES);
  const found: string[] = [];
  for (const path of files?.keys() ?? []) if (all || state.isTainted(path, await content(path))) found.push(join(to, relative(from, path)));
  if (files && found.length <= RECORD_FILES) return found;
  state.recordTaintedTree(to, 0);
  return [];
}

/**
 * 분류하지 못한 명령은 무엇을 쓸지 모른다: 작업 폴더를 앞뒤로 견준다. 도는 동안은 폴더째 적어 두어
 * 프로그램이 죽어도 남고, 끝난 뒤 새·바뀐 파일만 남긴다. 견줄 수 없으면 폴더째 적은 것이 남는다.
 * `compare` 는 명령이 끝난 뒤에, `cancel` 은 띄우지 않았을 때 부른다.
 */
export async function watchFolder(state: AgentState, folder: string): Promise<{ compare(): Promise<void>; cancel(): void }> {
  // 파일 시각은 시계보다 조금 거칠다.
  const release = state.recordTaintedTree(folder, Date.now() - 2000);
  const before = await listFiles(folder, SNAPSHOT_ENTRIES);
  const compare = async (): Promise<void> => {
    const after = before && (await listFiles(folder, SNAPSHOT_ENTRIES));
    if (!before || !after) return;
    const changed = [...after].filter(([path, shape]) => before.get(path) !== shape).map(([path]) => path);
    if (changed.length > RECORD_FILES) return;
    await record(state, changed);
    release();
  };
  return { compare, cancel: release };
}
