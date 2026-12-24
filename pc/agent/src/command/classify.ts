// 구문 나무를 분류표로 가른다(명세 08 §8). 순수하다: 경로는 적어만 두고 `judge.ts` 가 푼다. 모르면 묻는다.
import type { AskReason } from '@pickle/pc-protocol';
import table from './table.json' with { type: 'json' };
import type { Arg, Element, ParsedCommand, Redirect } from './tree.js';

type Kind = 'list' | 'read' | 'new' | 'write' | 'copy' | 'move' | 'rename' | 'info' | 'filter';
type Role = 'switch' | 'text' | 'path' | 'destination' | 'newname' | 'itemtype';
interface Entry {
  module: string;
  kind: Kind;
  params: Record<string, Role>;
  /** 끝이 `*` 면 남은 자리 인자를 모두 받는다. */
  positional: string[];
}

export const MODULES: readonly string[] = table.modules;
const COMMANDS = byLowerName(table.commands as Record<string, Entry>);
const ALIASES: Record<string, string> = table.aliases;
const RISKY = new Map(Object.entries(table.risky).flatMap(([reason, names]) => names.map((n) => [n, reason as AskReason])));
export const PROGRAMS = table.programs as Record<string, { at: string; opens: 'file' | 'folder' | 'nothing' }>;

/** 판정 때 디스크에서 볼 경로. */
export type PathUse =
  /** 내용을 읽는다: 있는 파일이어야 한다. */
  | { use: 'read'; path: string }
  | { use: 'list'; path: string; recurse: boolean }
  /** 새로 만든다: 없어야 하고 실행·설정 파일이 아니어야 한다. */
  | { use: 'create'; path: string }
  | { use: 'copy'; from: string; to: string }
  | { use: 'move'; from: string; to: string }
  | { use: 'rename'; from: string; newName: string }
  | { use: 'open'; path: string; kind: 'file' | 'folder' }
  /** 바로 여는 프로그램의 자리(`%SystemRoot%` 아래). */
  | { use: 'program'; at: string };

export interface Rewrite {
  start: number;
  end: number;
  /** 모듈 이름을 붙인 명령. 프로그램은 `program` 을 쓴다. */
  text?: string;
  program?: string;
}

export interface Classification {
  /** 비어 있고 경로도 통과해야 바로 돈다. */
  reasons: AskReason[];
  paths: PathUse[];
  rewrites: Rewrite[];
  /** 분류하지 못한 명령이 있어 바깥 글이 나올 수 있다(§10). */
  unknownOutput: boolean;
  /** PC 파일의 목록·내용이 결과에 나온다. */
  showsFiles: boolean;
}

/** 분류하지 못하는 까닭. 던져서 그 명령의 나머지를 버린다. */
class Unknown {
  constructor(readonly reason: AskReason = 'unclassified') {}
}
const no = (reason?: AskReason): never => {
  throw new Unknown(reason);
};

export function classify(parsed: ParsedCommand): Classification {
  const out: Classification = { reasons: [], paths: [], rewrites: [], unknownOutput: false, showsFiles: false };
  const fail = (e: unknown): void => {
    if (!(e instanceof Unknown)) throw e;
    out.reasons.push(e.reason);
    out.unknownOutput = out.showsFiles = true;
  };
  let commands = 0;
  let relocates = false;
  if (parsed.errors > 0 || parsed.statements.length === 0) fail(new Unknown());
  for (const statement of parsed.statements) {
    if (statement.t !== 'pipeline') {
      fail(new Unknown());
      continue;
    }
    statement.elements.forEach((element, index) => {
      try {
        const kind = classifyElement(element, index, statement.elements.length, out);
        if (element.t === 'command') commands++;
        if (kind === 'copy' || kind === 'move' || kind === 'rename') relocates = true;
      } catch (e) {
        fail(e);
      }
    });
  }
  // 이름을 옮기면 앞서 본 경로가 다른 것을 가리킬 수 있다: 옮기기·복사는 그것 하나일 때만.
  if (relocates && commands > 1) fail(new Unknown());
  out.reasons = [...new Set(out.reasons)];
  return out;
}

function classifyElement(element: Element, index: number, length: number, out: Classification): Kind | 'open' | null {
  if (element.t === 'value') {
    // 글·수를 흘려보내거나 파일에 적는 것만.
    if (index !== 0 || !isPlain(element.value)) no();
    redirects(element.redirects, out);
    return null;
  }
  if (element.t !== 'command' || element.op !== 'none' || element.name === null) return no();
  const name = element.name.toLowerCase();
  const risk = RISKY.get(name.replace(/\.exe$/, ''));
  if (risk) no(risk);
  if (name === 'start-process' || name === 'start' || name === 'saps') no(element.args.some(isRunAs) ? 'admin' : 'unclassified');
  redirects(element.redirects, out);

  const program = PROGRAMS[name.replace(/\.exe$/, '')];
  if (program) {
    openProgram(program, element, index, length, out);
    return 'open';
  }

  const isMkdir = table.newDirectory.includes(name);
  const canonical = isMkdir ? 'New-Item' : (ALIASES[name] ?? element.name);
  const found = COMMANDS.get(canonical.toLowerCase());
  if (!found) no();
  const [full, entry] = found!;
  const values = bind(entry, element.args);
  if (isMkdir) {
    if (values.has('ItemType')) no();
    values.set('ItemType', [{ t: 'str', v: 'Directory', quoted: false }]);
  }
  out.rewrites.push({ start: element.start, end: element.end, text: `${entry.module}\\${full}${isMkdir ? ' -ItemType Directory' : ''}` });

  const paths = [...(values.get('Path') ?? []), ...(values.get('FilePath') ?? []), ...(values.get('LiteralPath') ?? [])].flatMap(pathsOf);
  // 경로를 파이프에서 받으면 무엇인지 알 수 없다.
  if (index > 0 && entry.kind !== 'write' && entry.kind !== 'filter' && entry.kind !== 'info') no();

  switch (entry.kind) {
    case 'list': {
      const recurse = values.has('Recurse') || values.has('Depth');
      for (const path of paths.length ? paths : ['.']) out.paths.push({ use: 'list', path, recurse });
      out.showsFiles = true;
      break;
    }
    case 'read':
      if (!paths.length) no();
      for (const path of paths) out.paths.push({ use: 'read', path });
      out.showsFiles = true;
      break;
    case 'new': {
      const type = single(values.get('ItemType'))?.toLowerCase() ?? 'file';
      // 링크·정션은 다른 곳을 가리키게 만든다.
      if (type !== 'file' && type !== 'directory') no();
      if (!paths.length) no();
      for (const path of paths) out.paths.push({ use: 'create', path });
      break;
    }
    case 'write':
      if (paths.length !== 1) no();
      out.paths.push({ use: 'create', path: paths[0]! });
      break;
    case 'copy':
    case 'move': {
      const to = single(values.get('Destination'));
      if (paths.length !== 1 || to === null) no();
      out.paths.push({ use: entry.kind, from: paths[0]!, to: pathText(to!) });
      break;
    }
    case 'rename': {
      const newName = single(values.get('NewName'));
      if (paths.length !== 1 || newName === null || /[\\/:]/.test(newName!)) no();
      out.paths.push({ use: 'rename', from: paths[0]!, newName: pathText(newName!) });
      break;
    }
  }
  return entry.kind;
}

/** 인자를 매개변수 이름에 묶는다. 표에 없는 이름(줄여 쓴 것 포함)은 가르지 않는다. */
function bind(entry: Entry, args: Arg[]): Map<string, Arg[]> {
  const params = byLowerName<Role>({ ...entry.params, ...(table.commonParams as Record<string, Role>) });
  const values = new Map<string, Arg[]>();
  const positional: Arg[] = [];
  const add = (name: string, value?: Arg): void => {
    const list = values.get(name) ?? [];
    if (values.has(name) && !name.endsWith('*')) no();
    if (value) list.push(value);
    values.set(name, list);
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.t !== 'param') {
      positional.push(arg);
      continue;
    }
    const found = params.get(arg.name.toLowerCase());
    if (!found) no();
    const [name, role] = found!;
    if (role === 'switch') {
      if (arg.value && arg.value.t !== 'const') no();
      add(name);
      continue;
    }
    const value = arg.value ?? args[++i];
    if (!value || !isPlain(value)) no();
    add(name, value);
  }
  let slot = 0;
  for (const value of positional) {
    // 이름으로 이미 받은 자리는 건너뛴다(PowerShell 의 자리 묶기와 같다).
    while (slot < entry.positional.length && values.has(entry.positional[slot]!.replace('*', ''))) {
      if (entry.positional[slot]!.endsWith('*')) break;
      slot++;
    }
    const wanted = entry.positional[slot];
    if (!wanted || !isPlain(value)) no();
    const name = wanted!.replace('*', '');
    if (wanted!.endsWith('*')) values.set(name, [...(values.get(name) ?? []), value]);
    else {
      add(name, value);
      slot++;
    }
  }
  return values;
}

function openProgram(program: (typeof PROGRAMS)[string], element: Extract<Element, { t: 'command' }>, index: number, length: number, out: Classification): void {
  if (length !== 1 || index !== 0) no();
  const { args } = element;
  if (args.length > (program.opens === 'nothing' ? 0 : 1)) no();
  if (program.opens === 'folder' && args.length !== 1) no();
  out.paths.push({ use: 'program', at: program.at });
  if (args.length) {
    const arg = args[0]!;
    // 탐색기와 메모장은 `/…` 를 스위치로, `,` 를 구분자로 읽는다.
    if (arg.t !== 'str' || /^[-/]|[,"]/.test(arg.v)) no();
    out.paths.push({ use: 'open', path: pathText((arg as { v: string }).v), kind: program.opens as 'file' | 'folder' });
  }
  out.rewrites.push({ start: element.start, end: element.end, program: program.at });
}

function redirects(list: Redirect[], out: Classification): void {
  for (const r of list) {
    if (r.t === 'merge' || (r.target.t === 'const' && r.target.v === 'null')) continue;
    if (r.append) no('overwrite');
    if (r.target.t !== 'str') no();
    out.paths.push({ use: 'create', path: pathText((r.target as { v: string }).v) });
  }
}

const isPlain = (a: Arg): boolean => a.t === 'str' || a.t === 'num' || a.t === 'const' || (a.t === 'list' && a.items.every(isPlain));
const isRunAs = (a: Arg): boolean => (a.t === 'str' && a.v.toLowerCase() === 'runas') || (a.t === 'param' && !!a.value && isRunAs(a.value));

/** 하나짜리 글 값. 없으면 null, 글이 아니면 분류하지 않는다. */
function single(values: Arg[] | undefined): string | null {
  if (!values?.length) return null;
  const [first] = values;
  if (values.length !== 1 || first!.t !== 'str') return no();
  return (first as { v: string }).v;
}

/** 글자 그대로의 경로. 와일드카드·되돌림 문자·`..` 은 가르지 않는다. */
function pathText(path: string): string {
  if (!path || /[*?[\]`]/.test(path) || path.split(/[\\/]/).includes('..')) no();
  return path;
}

function pathsOf(arg: Arg): string[] {
  if (arg.t === 'list') return arg.items.flatMap(pathsOf);
  if (arg.t !== 'str') return no();
  return [pathText(arg.v)];
}

function byLowerName<T>(o: Record<string, T>): Map<string, [string, T]> {
  return new Map(Object.entries(o).map(([name, value]) => [name.toLowerCase(), [name, value]]));
}

/** 바로 도는 명령은 이름을 분류표의 자리(모듈·전체 경로)로 바꿔 실행한다. */
export function rewrite(command: string, rewrites: readonly Rewrite[], systemRoot: string): string {
  return [...rewrites]
    .sort((a, b) => b.start - a.start)
    .reduce((text, r) => text.slice(0, r.start) + (r.text ?? `& '${systemRoot}\\${r.program}'`) + text.slice(r.end), command);
}
