// `pc_run` 의 판정: 구문 나무를 가르고, 적힌 경로를 파일 도구와 같은 해석(§9)으로 푼다.
import { win32 } from 'node:path';
import type { AskReason, JudgeQuery } from '@pickle/pc-protocol';
import type { CommandJudge, Lookup, PathFacts } from '../policy/judge.js';
import { isExecutablePath, makesHwp, protectedPath, SECRET_FOLDERS, type PolicyPlaces } from '../policy/rules.js';
import { badSegment, expandPath, isInside, type Blocked } from '../policy/winPath.js';
import { classify, type Classification, type PathUse } from './classify.js';
import type { ParsedCommand } from './tree.js';

export type Parse = (command: string) => Promise<ParsedCommand>;

export interface CommandDeps {
  places: PolicyPlaces;
  lookup: Lookup;
  parse: Parse;
  /** `%SystemRoot%`. */
  systemRoot: string;
}

export interface Analysis extends Classification {
  kind: 'classified';
  /** 링크를 푼 작업 폴더. */
  folder: string;
  /** 내용을 읽는 파일의 실제 경로. */
  reads: string[];
  /** 새로 생기는 파일의 경로. */
  creates: string[];
  /** 복사·옮기기·이름 바꾸기의 원본. 내용은 나오지 않고 새 이름으로 옮겨 간다. */
  carries: string[];
  /** 통째로 옮기거나 복사하는 폴더. */
  moves: { from: string; to: string }[];
}

interface Resolved {
  path: string;
  facts: PathFacts;
}

class Stop {
  constructor(readonly block: Blocked) {}
}

/** 판정과 실행이 같은 것을 쓴다. */
export async function analyzeCommand(command: string, cwd: string | undefined, { places, lookup, parse, systemRoot }: CommandDeps): Promise<Analysis | Blocked> {
  let folder = places.pickle;
  const reasons: AskReason[] = [];

  /** 못 푸는 경로는 null(묻는다). 막는 곳이면 던진다. */
  async function resolve(input: string, base = folder): Promise<Resolved | null> {
    const expanded = expandPath(input, { home: places.home, pickle: base });
    if (expanded.kind === 'block') {
      if (expanded.code === 'network_path') throw new Stop(expanded);
      return null;
    }
    const stop = protectedPath(expanded.path, places);
    if (stop) throw new Stop(stop);
    const found = await lookup(expanded.path);
    if (found.kind === 'block') throw new Stop(found);
    const real = protectedPath(found.facts.real, places);
    if (real) throw new Stop(real);
    return { path: expanded.path, facts: found.facts };
  }

  const unknown = (reason: AskReason = 'unclassified'): void => void reasons.push(reason);
  const executable = (r: Resolved): boolean => isExecutablePath(r.path, places.pickle) || isExecutablePath(r.facts.real, places.pickle);
  const secretFolders = [...SECRET_FOLDERS.map((f) => win32.join(places.home, f)), ...(places.secretTargets ?? []), places.program];
  const reads: string[] = [];
  const creates: string[] = [];
  const carries: string[] = [];
  const moves: Analysis['moves'] = [];

  /** `source` 는 복사·옮기기·이름 바꾸기의 원본. */
  async function create(path: string, base?: string, source?: string): Promise<void> {
    const target = await resolve(path, base);
    if (!target) return unknown();
    if (target.facts.kind !== 'missing') unknown('overwrite');
    if (executable(target) || makesHwp(target.path, source)) unknown('executable');
    creates.push(target.facts.real);
  }

  /** 있는 보통 파일. 하드 링크·폴더는 묻는다. */
  async function file(path: string): Promise<Resolved | null> {
    const found = await resolve(path);
    if (!found || found.facts.kind !== 'file' || found.facts.links > 1) {
      unknown();
      return null;
    }
    return found;
  }

  /** 옮길 원본. 폴더는 묻고, 안에 든 것의 기록을 따라가게 돌려준다. */
  async function source(path: string): Promise<Resolved | null> {
    const found = await resolve(path);
    if (found?.facts.kind === 'dir') {
      unknown();
      return found;
    }
    const from = await file(path);
    if (from) carries.push(from.facts.real);
    return from;
  }

  async function check(use: PathUse): Promise<void> {
    switch (use.use) {
      case 'read': {
        const found = await file(use.path);
        if (found) reads.push(found.facts.real);
        return;
      }
      case 'list': {
        const found = await resolve(use.path);
        if (!found) return unknown();
        if (use.recurse && secretFolders.some((s) => isInside(s, found.facts.real))) unknown();
        return;
      }
      case 'create':
        return create(use.path);
      case 'copy':
      case 'move': {
        const from = await source(use.from);
        if (!from) return;
        const to = await resolve(use.to);
        if (!to) return unknown();
        // 폴더로 보내면 그 안에 같은 이름이 생긴다.
        const inside = to.facts.kind === 'dir';
        const target = inside ? win32.join(to.facts.real, win32.basename(from.facts.real)) : use.to;
        if (from.facts.kind === 'dir') return void moves.push({ from: from.facts.real, to: inside ? target : to.facts.real });
        return create(target, undefined, from.facts.real);
      }
      case 'rename': {
        const from = await source(use.from);
        if (!from) return;
        if (badSegment(use.newName) || use.newName === '.') return unknown();
        const beside = win32.dirname(from.facts.real);
        if (from.facts.kind === 'dir') return void moves.push({ from: from.facts.real, to: win32.join(beside, use.newName) });
        return create(use.newName, beside, from.facts.real);
      }
      case 'open': {
        const found = await resolve(use.path);
        if (!found || found.facts.kind !== (use.kind === 'file' ? 'file' : 'dir') || found.facts.links > 1) unknown();
        return;
      }
      case 'program': {
        const at = win32.join(systemRoot, use.at);
        const found = await lookup(at);
        if (found.kind === 'block' || found.facts.kind !== 'file' || found.facts.real.toLowerCase() !== at.toLowerCase()) unknown();
      }
    }
  }

  try {
    if (cwd !== undefined) {
      const found = await resolve(cwd, places.pickle);
      // 폴더 이름의 와일드카드 글자는 상대 경로를 다르게 풀게 한다.
      if (!found || found.facts.kind !== 'dir' || /[*?[\]`]/.test(found.facts.real)) unknown();
      if (found) folder = found.facts.real;
    }
    const parsed = await parse(command);
    // 분류하지 못하는 명령이라도 글자 그대로 적힌 비밀 경로는 막는다.
    // 글 속에 적힌 경로(`iex "gc C:\…"`)는 낱말로도 본다.
    for (const literal of parsed.literals.flatMap((l) => [l, ...l.split(/[\s'"`;|()]+/)])) if (/^~|[\\/]/.test(literal)) await resolveLiteral(literal);
    const result = classify(parsed);
    for (const use of result.paths) await check(use);
    return { ...result, kind: 'classified', folder, reads, creates, carries, moves, reasons: [...new Set([...reasons, ...result.reasons])] };
  } catch (e) {
    if (e instanceof Stop) return e.block;
    throw e;
  }

  async function resolveLiteral(literal: string): Promise<void> {
    const expanded = expandPath(literal, { home: places.home, pickle: folder });
    if (expanded.kind === 'block') return;
    const stop = protectedPath(expanded.path, places);
    if (stop) throw new Stop(stop);
  }
}

export function createCommandJudge(deps: CommandDeps): CommandJudge {
  return async ({ input }: JudgeQuery) => {
    const found = await analyzeCommand(String(input.command), input.cwd === undefined ? undefined : String(input.cwd), deps);
    if (found.kind === 'block') return found;
    return { kind: 'classified', folder: found.folder, reasons: found.reasons };
  };
}
