// 윈도우 경로의 글자 검사(명세 08 §9). 순수하다: 디스크를 보지 않는다. 링크·짧은 이름은 `lookup` 이 푼다.
import { win32 } from 'node:path';
import type { BlockCode } from '@pickle/pc-protocol';

export interface Blocked {
  kind: 'block';
  code: BlockCode;
  reason: string;
}

export const blocked = (code: BlockCode, reason: string): Blocked => ({ kind: 'block', code, reason });

const NETWORK = () => blocked('network_path', '네트워크·장치 경로는 쓸 수 없어요.');
const BAD = (why: string) => blocked('bad_path', why);

// `NUL.txt`, `COM1 .log` 도 장치로 열린다.
const DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;

/** 경로의 한 토막(`.`·`..` 이 아닌 것)이 파일 이름으로 쓸 수 없는 것이면 까닭. */
export function badSegment(name: string): string | null {
  if (name.includes(':')) return '`:` 가 든 이름(파일 스트림)은 쓸 수 없어요.';
  if (/[<>"|?*]/.test(name) || [...name].some((c) => c < ' ')) return '파일 이름에 쓸 수 없는 글자가 있어요.';
  if (/[. ]$/.test(name)) return '점이나 공백으로 끝나는 이름은 쓸 수 없어요.';
  if (DEVICE.test(name.split('.')[0]!.trimEnd())) return '장치 이름은 파일로 쓸 수 없어요.';
  return null;
}

/**
 * 도구가 받은 경로를 `..` 을 정리한 드라이브 절대 경로로 편다.
 * 상대 경로는 「피클」 폴더 기준이고 `~` 는 사용자 폴더다.
 */
export function expandPath(input: string, { home, pickle }: { home: string; pickle: string }): { kind: 'path'; path: string } | Blocked {
  let raw = input.replaceAll('/', '\\');
  if (!raw) return BAD('경로가 비어 있어요.');
  if (raw.startsWith('\\\\') || raw.startsWith('\\??\\')) return NETWORK();
  let base = pickle;
  if (raw === '~' || raw.startsWith('~\\')) {
    base = home;
    raw = raw.slice(2);
  }
  const drive = /^[A-Za-z]:\\/.exec(raw)?.[0];
  if (!drive && /^[A-Za-z]:/.test(raw)) return BAD('드라이브 글자 뒤에는 `\\` 가 있어야 해요.');
  if (!drive && raw.startsWith('\\')) return BAD('드라이브 글자가 없는 경로는 쓸 수 없어요.');
  for (const part of raw.slice(drive?.length ?? 0).split('\\')) {
    if (part === '' || part === '.' || part === '..') continue;
    const why = badSegment(part);
    if (why) return BAD(why);
  }
  return { kind: 'path', path: win32.resolve(drive ? drive : base, raw.slice(drive?.length ?? 0) || '.') };
}

const segments = (path: string): string[] => path.split('\\').filter(Boolean);

/**
 * `path` 가 `root` 자신이거나 그 안이다. 둘 다 정리한 절대 경로.
 * 막는 곳을 볼 때는 대소문자를 무시하고, 「안이라 바로」를 볼 때는 `exact` 로 실제 경로끼리 글자 그대로 본다.
 */
export function isInside(path: string, root: string, { exact = false } = {}): boolean {
  const fold = (s: string) => (exact ? s : s.toLowerCase());
  const p = segments(path);
  const r = segments(root);
  return r.length > 0 && r.length <= p.length && r.every((s, i) => fold(s) === fold(p[i]!));
}
