// 윈도우의 파일 시스템 사실(명세 08 §9): 네트워크 드라이브, 링크·정션, 짧은 이름·대소문자.
import { execFile } from 'node:child_process';
import { realpath } from 'node:fs';
import { lstat, mkdir, readlink, stat } from 'node:fs/promises';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import type { Lookup } from '../policy/judge.js';
import { SECRET_FOLDERS, type PolicyPlaces } from '../policy/rules.js';
import { blocked } from '../policy/winPath.js';

const run = promisify(execFile);
// `fs/promises` 에는 `native` 가 없다. 짧은 이름·`subst` 는 `native` 만 푼다.
const realpathNative = promisify(realpath.native);

/** 작업 폴더의 같은 이름이 잡히지 않게 전체 경로로 띄운다. */
export const powershellPath = (): string => win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/** 우리가 적은 고정 명령만 돌린다. 모델·서버의 글을 넣지 않는다. */
export async function powershell(script: string): Promise<string> {
  const command = `$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;${script}`;
  const { stdout } = await run(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', command], { timeout: 30_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
  return stdout.replaceAll('\r\n', '\n').trim();
}

/** 드라이브 글자(대문자) → 이 PC 에 붙은 드라이브면 true. */
export type Drives = () => Promise<ReadonlyMap<string, boolean>>;

const LOCAL_DRIVES = new Set(['Fixed', 'Removable', 'CDRom', 'Ram']);

/** `DriveInfo` 는 네트워크에 접속하지 않고 종류를 준다. */
export function windowsDrives(now: () => number = Date.now): Drives {
  let cached: { at: number; drives: Promise<Map<string, boolean>> } | null = null;
  return () => {
    if (!cached || now() - cached.at >= 5000) {
      const drives = powershell('[IO.DriveInfo]::GetDrives() | ForEach-Object { "$($_.Name)|$($_.DriveType)" }').then(
        (out) => new Map(out.split('\n').map((line) => [line[0]!.toUpperCase(), LOCAL_DRIVES.has(line.split('|')[1] ?? '')])),
      );
      drives.catch(() => (cached = null));
      cached = { at: now(), drives };
    }
    return cached.drives;
  };
}

const NETWORK = () => blocked('network_path', '네트워크·장치 경로는 쓸 수 없어요.');
const UNREADABLE = () => blocked('bad_path', '그 경로를 확인할 수 없어요.');
const gone = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '');

/**
 * 토막마다 링크를 먼저 읽는다: 네트워크를 가리키는 링크는 따라가기 전에(접속만으로 자격 증명이 나갈 수 있다) 막는다.
 * 그 뒤 `realpath.native` 가 짧은 이름·대소문자·`subst` 를 푼다.
 */
export function createLookup(drives: Drives): Lookup {
  return async (input) => {
    let path = input;
    try {
      for (let hops = 0; hops <= 16; hops++) {
        const { root } = win32.parse(path);
        if (!/^[A-Za-z]:\\$/.test(root)) return NETWORK();
        const local = (await drives()).get(root[0]!.toUpperCase());
        if (local === undefined) return blocked('bad_path', '그런 드라이브가 없어요.');
        if (!local) return NETWORK();

        const parts = path.slice(root.length).split('\\').filter(Boolean);
        let current = root;
        let next: string | null = null;
        let at = 0;
        for (; at < parts.length; at++) {
          const step = win32.join(current, parts[at]!);
          const found = await lstat(step).catch((e) => {
            if (gone(e)) return null;
            throw e;
          });
          if (!found) break;
          if (found.isSymbolicLink()) {
            const link = (await readlink(step)).replace(/^\\\\\?\\(?=[A-Za-z]:)/, '');
            if (/^[\\/]{2}/.test(link) || link.startsWith('\\??\\')) return NETWORK();
            next = win32.join(win32.resolve(current, link), ...parts.slice(at + 1));
            break;
          }
          current = step;
        }
        if (next !== null) {
          path = next;
          continue;
        }

        const base = await realpathNative(current);
        if (base.startsWith('\\\\')) return NETWORK();
        const rest = parts.slice(at);
        if (rest.length) return { kind: 'facts', facts: { real: win32.join(base, ...rest), kind: 'missing', links: 1 } };
        const info = await stat(base, { bigint: true });
        const kind = info.isFile() ? 'file' : info.isDirectory() ? 'dir' : 'other';
        return { kind: 'facts', facts: { real: base, kind, links: kind === 'file' ? Number(info.nlink) : 1, id: `${info.dev}:${info.ino}` } };
      }
      return UNREADABLE();
    } catch {
      return UNREADABLE();
    }
  };
}

/** 「피클」 폴더를 만들고 판정에 쓰는 자리를 실제 경로로 편다. */
export async function loadPlaces({ home, localAppData }: { home: string; localAppData: string }): Promise<PolicyPlaces> {
  await mkdir(win32.join(home, '피클'), { recursive: true });
  const real = await realpathNative(home);
  const program = win32.join(localAppData, 'Pickle');
  await mkdir(program, { recursive: true });
  const secretTargets = [];
  for (const folder of SECRET_FOLDERS) {
    const target = await realpathNative(win32.join(real, folder)).catch(() => null);
    if (target && target.toLowerCase() !== win32.join(real, folder).toLowerCase()) secretTargets.push(target);
  }
  return { home: real, pickle: await realpathNative(win32.join(real, '피클')), program: await realpathNative(program), secretTargets };
}
