// 파일·정보 도구의 PC 쪽 실행(명세 08 §7). 허락은 `PcRuntime` 이 끝낸 뒤에 여기로 온다.
import { constants, type BigIntStats } from 'node:fs';
import { lstat, mkdir, open, readdir, rmdir, unlink, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import iconv from 'iconv-lite';
import { PC_LIMITS, type PcCall, type PcToolName } from '@pickle/pc-protocol';
import type { Execute, PcExecution } from '@pickle/pc-protocol/agent';
import type { FileTarget } from '../policy/judge.js';
import type { Blocked } from '../policy/winPath.js';
import type { AgentState } from '../state/agentState.js';
import { maskOutput } from './mask.js';

export const FILE_LIMITS = {
  listRows: 500,
  readChars: 20_000,
  searchHits: 200,
  searchSeconds: 60,
  sentPerTask: 10,
  infoLines: 500,
} as const;

export interface FileExecutorDeps {
  /** 판정과 같은 해석(`resolveTarget`). */
  resolve(input: string): Promise<({ kind: 'target' } & FileTarget) | Blocked>;
  /** 폴더를 훑을 때 건너뛸 막는 곳(`protectedPath`). */
  isProtected(path: string): boolean;
  /** 「인터넷에서 받음」 표시가 있는 파일. */
  downloaded(path: string): Promise<boolean>;
  /** `pc_info` 의 글. */
  info(kind: string): Promise<string>;
  state: AgentState;
  now?: () => number;
}

/** 모델에게 돌려줄 실패. */
class Failed extends Error {}

type Context = Parameters<Execute>[1];

const identity = (s: BigIntStats): string => `${s.dev}:${s.ino}`;
const done = (text: string, extra: Partial<PcExecution> & { truncated?: boolean } = {}): PcExecution => {
  const { truncated, ...rest } = extra;
  return { ok: true, output: { text, ...(truncated ? { truncated } : {}) }, ...rest };
};

export function createFileExecutor(deps: FileExecutorDeps): Execute {
  const now = deps.now ?? Date.now;

  async function target(input: unknown): Promise<FileTarget> {
    const found = await deps.resolve(String(input));
    if (found.kind === 'block') throw new Failed(found.reason);
    return found;
  }

  async function existing(input: unknown, kind: 'file' | 'dir'): Promise<FileTarget> {
    const t = await target(input);
    if (t.facts.kind !== kind) throw new Failed(t.facts.kind === 'missing' ? '그런 경로가 없어요.' : kind === 'file' ? '파일이 아니에요.' : '폴더가 아니에요.');
    return t;
  }

  /** 검사한 파일을 연다. 그 사이에 링크가 바뀌었으면 연 핸들의 파일 id 가 다르다. */
  async function openChecked({ facts }: FileTarget, flags: string | number): Promise<FileHandle> {
    const handle = await open(facts.real, flags);
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || (facts.id !== undefined && identity(stat) !== facts.id) || Number(stat.nlink) > facts.links) {
      await handle.close();
      throw new Failed('확인한 뒤에 파일이 바뀌었어요.');
    }
    return handle;
  }

  async function readWhole(t: FileTarget): Promise<Buffer> {
    const handle = await openChecked(t, 'r');
    try {
      if ((await handle.stat()).size > PC_LIMITS.fileBytes) throw new Failed('파일이 10MB 를 넘어요.');
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }

  const fromOutside = async (path: string, content: Buffer): Promise<boolean> => deps.state.isTainted(path, content) || (await deps.downloaded(path));

  async function list(input: PcCall['input']): Promise<PcExecution> {
    const { facts } = await existing(input.path, 'dir');
    const entries = (await readdir(facts.real, { withFileTypes: true })).sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
    const rows = await Promise.all(
      entries.slice(0, FILE_LIMITS.listRows).map(async (e) => {
        if (e.isDirectory()) return `${e.name}\\`;
        if (e.isSymbolicLink()) return `${e.name} (링크)`;
        const size = await lstat(join(facts.real, e.name)).then((s) => s.size, () => null);
        return size === null ? e.name : `${e.name}\t${size}`;
      }),
    );
    const cut = entries.length > rows.length;
    const head = `${facts.real} (${entries.length}개${cut ? `, 앞 ${rows.length}개만` : ''})`;
    return done(maskOutput([head, ...rows].join('\n')), { pcRead: true, truncated: cut });
  }

  async function read(input: PcCall['input'], { mask: hide = (t) => t }: Context): Promise<PcExecution> {
    const t = await existing(input.path, 'file');
    const content = await readWhole(t);
    const text = decodeText(content);
    if (text === null) throw new Failed('글 파일이 아니에요.');
    // 가린 뒤에 자른다: 자른 자리에 걸친 비밀이 남지 않는다.
    const masked = maskOutput(hide(text));
    const offset = Number(input.offset ?? 0);
    const end = offset + FILE_LIMITS.readChars;
    const part = masked.slice(offset, end).toWellFormed();
    const cut = masked.length > end;
    return done(cut ? `${part}\n…(전체 ${masked.length}자. 이어서 읽으려면 offset=${end})` : part, { pcRead: true, tainted: await fromOutside(t.facts.real, content), truncated: cut });
  }

  async function search(input: PcCall['input'], { signal, mask: hide = (t) => t }: Context): Promise<PcExecution> {
    const { facts } = await existing(input.path, 'dir');
    const byName = input.name ? nameMatcher(String(input.name)) : null;
    const needle = input.text ? String(input.text).toLowerCase() : null;
    const deadline = now() + FILE_LIMITS.searchSeconds * 1000;
    const hits: string[] = [];
    let tainted = false;
    let stopped = '';
    const folders = [facts.real];
    walk: for (let dir = folders.shift(); dir !== undefined; dir = folders.shift()) {
      // 읽을 수 없는 폴더는 건너뛴다.
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        if (signal.aborted || now() >= deadline) {
          stopped = `${FILE_LIMITS.searchSeconds}초가 지나 여기까지예요.`;
          break walk;
        }
        const path = join(dir, e.name);
        // 링크·정션은 따라가지 않는다.
        if (e.isSymbolicLink() || deps.isProtected(path)) continue;
        if (e.isDirectory()) folders.push(path);
        if (byName && !byName(e.name)) continue;
        const shown = relative(facts.real, path);
        if (needle === null) hits.push(e.isDirectory() ? `${shown}\\` : shown);
        else if (e.isFile()) {
          const found = await grep(path, needle);
          if (!found) continue;
          tainted ||= await fromOutside(path, found.content);
          hits.push(`${shown}:${found.line}: ${maskOutput(hide(found.text)).slice(0, 200)}`);
        }
        if (hits.length >= FILE_LIMITS.searchHits) {
          stopped = `${FILE_LIMITS.searchHits}건까지만 보여요.`;
          break walk;
        }
      }
    }
    const text = [`${facts.real} 에서 ${hits.length}건`, ...hits, ...(stopped ? [stopped] : [])].join('\n');
    return done(text, { pcRead: true, tainted, truncated: !!stopped });
  }

  /** 하드 링크는 어디의 내용인지 알 수 없어 열지 않는다. */
  async function grep(path: string, needle: string): Promise<{ content: Buffer; line: number; text: string } | null> {
    const stat = await lstat(path, { bigint: true }).catch(() => null);
    if (!stat?.isFile() || stat.nlink > 1n || stat.size > BigInt(PC_LIMITS.fileBytes)) return null;
    const content = await readWhole({ path, facts: { real: path, kind: 'file', links: 1, id: identity(stat) } }).catch(() => null);
    const text = content && decodeText(content);
    if (!content || text === null) return null;
    const lines = text.split(/\r?\n/);
    const at = lines.findIndex((l) => l.toLowerCase().includes(needle));
    return at < 0 ? null : { content, line: at + 1, text: lines[at]! };
  }

  async function write(input: PcCall['input'], { tainted }: Context): Promise<PcExecution> {
    const t = await target(input.path);
    const { real, kind } = t.facts;
    if (kind !== 'file' && kind !== 'missing') throw new Failed('파일이 아니에요.');
    const content = String(input.content);
    let handle: FileHandle;
    let data: Buffer;
    let changed = '';
    if (kind === 'missing') {
      await mkdir(dirname(real), { recursive: true });
      handle = await open(real, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR);
      // 만드는 사이에 윗 폴더가 링크로 바뀌었으면 다른 곳에 생긴다.
      const made = await deps.resolve(String(input.path));
      if (made.kind === 'block' || made.facts.real.toLowerCase() !== real.toLowerCase()) {
        await handle.close();
        await unlink(real);
        throw new Failed('확인한 뒤에 폴더가 바뀌었어요.');
      }
    } else {
      // 열기만 하고 확인한 뒤에 비운다.
      handle = await openChecked(t, 'r+');
    }
    try {
      const size = (await handle.stat()).size;
      const append = input.append === true;
      // 있던 글의 인코딩을 본다. 10MB 를 넘으면 읽지 않는다.
      const readable = size > 0 && size <= PC_LIMITS.fileBytes;
      const before = readable ? detectText(await handle.readFile()) : null;
      if (append && size > 0) {
        if (!readable) throw new Failed('파일이 10MB 를 넘어 덧붙이지 않았어요.');
        if (!before) throw new Failed('파일의 인코딩을 알 수 없어 덧붙이지 않았어요.');
        const added = encodeAs(matchNewlines(content.replace(/^\uFEFF/, ''), before.text), before.encoding);
        if (!added) throw new Failed('CP949 로 적을 수 없는 글자(이모지 등)가 있어 덧붙이지 않았어요.');
        data = added;
        // 덧붙이기는 앞머리를 다시 쓰지 않아 BOM 을 붙이지 못한다. 영문만 있던 표에 처음 한글이 들어가면 알린다.
        if (CSV.test(real) && before.encoding === 'utf-8' && !before.bom && isAscii(before.text) && !isAscii(content)) changed = ` ${EXCEL_NOTE}`;
      } else data = encodeText(real, content);
      const at = append ? size : 0;
      if (at === 0) await handle.truncate(0);
      // 덮어쓰기는 UTF-8 로 쓴다. 있던 것과 달라지면 결과에 알린다.
      if (!append && before) changed = encodingChange(before, data);
      await handle.write(data, 0, data.length, at);
      if (tainted) {
        const whole = Buffer.alloc(at + data.length);
        if (whole.length <= PC_LIMITS.fileBytes) await handle.read(whole, 0, whole.length, 0);
        deps.state.recordTainted(real, whole.length <= PC_LIMITS.fileBytes ? whole : Buffer.alloc(0));
      }
    } finally {
      await handle.close();
    }
    return done(`${real} 에 ${data.length}바이트를 ${input.append === true ? '덧붙였어요' : '썼어요'}.${changed}`);
  }

  async function remove(input: PcCall['input']): Promise<PcExecution> {
    const t = await target(input.path);
    const { real, kind, id } = t.facts;
    // 링크를 지우라는 말이 가리키는 것까지 지우는 일이 되지 않게 한다.
    if ((await lstat(t.path).catch(() => null))?.isSymbolicLink()) throw new Failed('링크는 지우지 않아요.');
    if (kind !== 'file' && kind !== 'dir') throw new Failed('그런 파일이나 폴더가 없어요.');
    const stat = await lstat(real, { bigint: true });
    if (id !== undefined && identity(stat) !== id) throw new Failed('확인한 뒤에 파일이 바뀌었어요.');
    if (kind === 'file') await unlink(real);
    else {
      await rmdir(real).catch((e: NodeJS.ErrnoException) => {
        throw e.code === 'ENOTEMPTY' ? new Failed('폴더가 비어 있지 않아요.') : e;
      });
    }
    return done(`${real} 을(를) 지웠어요.`);
  }

  async function sendFile(input: PcCall['input'], { taskId }: PcCall): Promise<PcExecution> {
    const t = await existing(input.path, 'file');
    const content = await readWhole(t);
    if (!deps.state.countSend(taskId, FILE_LIMITS.sentPerTask)) throw new Failed(`한 일에서 보낼 수 있는 파일은 ${FILE_LIMITS.sentPerTask}개까지예요.`);
    const name = basename(t.facts.real);
    return {
      ok: true,
      output: { text: `${name}(${content.length}바이트)을 보관함으로 보냈어요.`, file: { name, mime: mimeOf(name), data: content.toString('base64') } },
      tainted: await fromOutside(t.facts.real, content),
    };
  }

  async function info(input: PcCall['input']): Promise<PcExecution> {
    const lines = (await deps.info(String(input.kind))).split('\n');
    const cut = lines.length > FILE_LIMITS.infoLines;
    return done(maskOutput(lines.slice(0, FILE_LIMITS.infoLines).join('\n')), { truncated: cut });
  }

  const tools: Partial<Record<PcToolName, (call: PcCall, context: Context) => Promise<PcExecution>>> = {
    pc_list: (c) => list(c.input),
    pc_read: (c, context) => read(c.input, context),
    pc_search: (c, context) => search(c.input, context),
    pc_info: (c) => info(c.input),
    pc_write: (c, context) => write(c.input, context),
    pc_delete: (c) => remove(c.input),
    pc_send_file: (c) => sendFile(c.input, c),
  };

  return async (call, context) => {
    const run = tools[call.tool];
    if (!run) return { ok: false, output: { text: '이 PC 프로그램은 아직 할 수 없는 일이에요.' } };
    try {
      return await run(call, context);
    } catch (e) {
      if (e instanceof Failed) return { ok: false, output: { text: e.message } };
      // 시스템의 오류 글은 까닭 코드만 돌려준다.
      return { ok: false, output: { text: `하지 못했어요(${(e as NodeJS.ErrnoException).code ?? '오류'}).` } };
    }
  };
}

type Encoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'cp949';

export interface DetectedText {
  encoding: Encoding;
  bom: boolean;
  /** BOM 을 뗀 글. */
  text: string;
}

/** UTF-8, BOM 이 있는 UTF-16(PowerShell 5 의 기본), 아니면 CP949. 글이 아니면 null. */
export function detectText(content: Buffer): DetectedText | null {
  const decode = (encoding: 'utf-8' | 'utf-16le' | 'utf-16be', fatal = true): string | null => {
    try {
      return new TextDecoder(encoding, { fatal }).decode(content);
    } catch {
      return null;
    }
  };
  const starts = (...bytes: number[]): boolean => bytes.every((b, i) => content[i] === b);
  // UTF-32 는 다루지 않는다.
  if (starts(0xff, 0xfe, 0, 0) || starts(0, 0, 0xfe, 0xff)) return null;
  const wide = starts(0xff, 0xfe) ? 'utf-16le' : starts(0xfe, 0xff) ? 'utf-16be' : null;
  if (wide) {
    const text = content.length % 2 ? null : decode(wide, false);
    return text === null ? null : { encoding: wide, bom: true, text };
  }
  if (content.includes(0)) return null;
  const utf8 = decode('utf-8');
  if (utf8 !== null) return { encoding: 'utf-8', bom: starts(0xef, 0xbb, 0xbf), text: utf8 };
  // `TextDecoder('euc-kr')` 는 windows-949 를 다 풀지 않는다(「똠」「갂」).
  const ansi = iconv.decode(content, 'cp949');
  return ansi.includes('\uFFFD') ? null : { encoding: 'cp949', bom: false, text: ansi };
}

export const decodeText = (content: Buffer): string | null => detectText(content)?.text ?? null;

/** BOM 없이 적는다. 그 인코딩에 없는 글자가 있으면 null. */
function encodeAs(text: string, encoding: Encoding): Buffer | null {
  if (encoding === 'utf-8') return Buffer.from(text, 'utf8');
  if (encoding === 'utf-16le') return Buffer.from(text, 'utf16le');
  if (encoding === 'utf-16be') return Buffer.from(text, 'utf16le').swap16();
  const data = iconv.encode(text, 'cp949');
  // 없는 글자는 말없이 `?` 가 된다.
  return iconv.decode(data, 'cp949') === text ? data : null;
}

/** 있던 글의 첫 줄바꿈을 따른다. */
function matchNewlines(text: string, before: string): string {
  const at = before.indexOf('\n');
  return at < 0 ? text : text.replace(/\r?\n/g, before[at - 1] === '\r' ? '\r\n' : '\n');
}

const CSV = /\.[ct]sv$/i;
const isAscii = (text: string): boolean => Buffer.byteLength(text) === text.length;
const EXCEL_NOTE = 'BOM 이 없는 파일이라 엑셀에서는 한글이 깨져 보일 수 있어요. append 없이 전체 내용을 다시 쓰면 바르게 보여요.';

/** 새 글은 엑셀이 BOM 없는 CSV 를 시스템 코드 페이지로 읽어 한글 CSV 에만 BOM 을 붙인다. */
function encodeText(path: string, content: string): Buffer {
  const bom = CSV.test(path) && !isAscii(content) && !content.startsWith('\uFEFF');
  return Buffer.from(bom ? `\uFEFF${content}` : content, 'utf8');
}

function encodingChange(before: DetectedText, after: Buffer): string {
  const name = (encoding: Encoding, bom: boolean): string => `${encoding.toUpperCase()}${encoding === 'utf-8' && bom ? '(BOM)' : ''}`;
  const from = name(before.encoding, before.bom);
  const to = name('utf-8', after.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])));
  // BOM 이 새로 붙는 것은 알리지 않는다.
  return from === to || from === 'UTF-8' ? '' : ` 있던 인코딩이 ${from} 에서 ${to} 로 바뀌었어요.`;
}

/** `*`·`?` 가 있으면 무늬, 없으면 이름에 든 글자. */
function nameMatcher(pattern: string): (name: string) => boolean {
  const wanted = pattern.toLowerCase();
  if (!/[*?]/.test(wanted)) return (name) => name.toLowerCase().includes(wanted);
  // 정규식은 `*` 가 많으면 오래 걸린다.
  return (name) => globMatches(wanted, name.toLowerCase());
}

function globMatches(pattern: string, name: string): boolean {
  let p = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    if (pattern[p] === '*') {
      star = p++;
      mark = n;
    } else if (pattern[p] === '?' || pattern[p] === name[n]) {
      p++;
      n++;
    } else if (star >= 0) {
      p = star + 1;
      n = ++mark;
    } else return false;
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}

const MIME: Record<string, string> = {
  txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', pdf: 'application/pdf',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', zip: 'application/zip',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', hwp: 'application/x-hwp', hwpx: 'application/hwp+zip',
};

const mimeOf = (name: string): string => MIME[name.slice(name.lastIndexOf('.') + 1).toLowerCase()] ?? 'application/octet-stream';
