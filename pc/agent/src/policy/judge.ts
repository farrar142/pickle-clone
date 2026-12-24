// §8 판정 표. 표를 가르는 함수는 순수하고, 파일 시스템 사실·명령·주소는 밖에서 끼워 넣는다.
import { win32 } from 'node:path';
import { PC_LIMITS, type AskReason, type Judge, type JudgeQuery, type PcToolName, type Verdict } from '@pickle/pc-protocol';
import { isExecutablePath, makesHwp, protectedPath, type PolicyPlaces } from './rules.js';
import { blocked, expandPath, type Blocked } from './winPath.js';

/** 경로 하나의 파일 시스템 사실. */
export interface PathFacts {
  /**
   * 링크·정션·짧은 이름·대소문자를 푼 경로.
   * 없는 파일이면 있는 윗 폴더의 실제 경로에 남은 이름을 붙인 것이다.
   */
  real: string;
  kind: 'file' | 'dir' | 'other' | 'missing';
  /** 하드 링크 수. 파일이 아니면 1. */
  links: number;
  /** 파일 id(`dev:ino`). 연 핸들의 것과 비교한다. */
  id?: string;
}

/** `expandPath` 를 지난 경로의 사실. 네트워크 드라이브거나 링크가 밖(네트워크·장치)을 가리키면 막는다. */
export type Lookup = (path: string) => Promise<{ kind: 'facts'; facts: PathFacts } | Blocked>;

/** 명령 판정(`pc_run`). 수준·오염에 따른 물음은 `createJudge` 가 더한다. */
export type CommandJudge = (query: JudgeQuery) => Promise<
  | Blocked
  | {
      kind: 'classified';
      /** 링크를 푼 작업 폴더. */
      folder: string;
      /** 비어 있으면 「필요할 때만」·오염 전에 바로 돈다. 못 가르면 `unclassified`. */
      reasons: AskReason[];
    }
>;

/** 주소 판정(`browser_open`). `query.tainted`·`query.pcRead` 로 새 사이트를 가른다. 수준은 보지 않는다. */
export type AddressJudge = (query: JudgeQuery) => Promise<Verdict>;

/** 이름 풀이 결과. `addresses` 가 null 이면 풀지 못한 것이다. */
export interface NameFacts {
  host: string;
  addresses: readonly string[] | null;
}

export type FileTool = Extract<PcToolName, 'pc_list' | 'pc_read' | 'pc_search' | 'pc_write' | 'pc_delete' | 'pc_send_file'>;
const FILE_TOOLS: readonly string[] = ['pc_list', 'pc_read', 'pc_search', 'pc_write', 'pc_delete', 'pc_send_file'] satisfies FileTool[];
export const isFileTool = (tool: PcToolName): tool is FileTool => FILE_TOOLS.includes(tool);

export interface FileTarget {
  /** `expandPath` 의 결과. */
  path: string;
  facts: PathFacts;
}

/** 입력한 경로를 §9 의 순서로 본다. 판정과 실행이 같은 것을 쓴다. */
export async function resolveTarget(input: string, places: PolicyPlaces, lookup: Lookup): Promise<({ kind: 'target' } & FileTarget) | Blocked> {
  const expanded = expandPath(input, places);
  if (expanded.kind === 'block') return expanded;
  // 막는 곳은 디스크에 닿기 전에 거른다.
  const stop = protectedPath(expanded.path, places);
  if (stop) return stop;
  const found = await lookup(expanded.path);
  if (found.kind === 'block') return found;
  return protectedPath(found.facts.real, places) ?? { kind: 'target', path: expanded.path, facts: found.facts };
}

const ask = (reasons: AskReason[], folder: string): Verdict => (reasons.length ? { kind: 'ask', reasons: [...new Set(reasons)], folder } : { kind: 'run' });

/** 「피클」 폴더 밖 읽기의 까닭. 풀지 않은 바깥 글이 있거나 「매번」이면 묻는다. */
const outsideRead = (query: JudgeQuery): AskReason[] => (unreleased(query) ? ['tainted'] : query.level === 'ask_always' ? ['level'] : []);

/** 바깥 글 때문에 물어야 하는 일. 폰이 풀었으면 허락 수준을 따른다. */
const unreleased = ({ tainted, released }: JudgeQuery): boolean => tainted && !released;

/** 판정 표의 파일 줄. */
export function judgeFile(query: JudgeQuery, { path, facts }: FileTarget, places: PolicyPlaces): Verdict {
  const stop = protectedPath(path, places) ?? protectedPath(facts.real, places);
  if (stop) return stop;
  // 하드 링크는 같은 내용이 어디에 또 있는지 알 수 없다: 「피클」 폴더 안으로 치지 않고 묻는다.
  const linked = facts.kind === 'file' && facts.links > 1;
  const inPickle = !linked && isInsidePickle(facts.real, places);
  const folder = facts.kind === 'dir' && query.tool !== 'pc_delete' ? facts.real : win32.dirname(facts.real);
  const reasons: AskReason[] = linked ? ['unclassified'] : [];

  if (query.tool === 'pc_delete') reasons.push('delete', ...(unreleased(query) ? (['tainted'] as const) : []));
  else if (query.tool === 'pc_write') {
    if (isExecutablePath(path, places.pickle) || isExecutablePath(facts.real, places.pickle) || makesHwp(path)) reasons.push('executable');
    if (!inPickle) {
      if (facts.kind !== 'missing' || query.input.append === true) reasons.push('overwrite');
      else if (!unreleased(query) && query.level !== 'ask_when_needed') reasons.push('level');
      // 다른 까닭으로 묻는 카드에도 보여야 「실행」 한 번으로 풀린다.
      if (unreleased(query)) reasons.push('tainted');
    }
  } else if (!inPickle) reasons.push(...outsideRead(query));

  const verdict = ask(reasons, folder);
  // 카드에 다 펼쳐 볼 수 없는 길이는 승인받지 않는다.
  if (verdict.kind === 'ask' && query.tool === 'pc_write' && String(query.input.content).length > PC_LIMITS.approvableWriteChars) {
    return blocked('too_large', `승인이 필요한 쓰기는 ${PC_LIMITS.approvableWriteChars}자까지예요.`);
  }
  return verdict;
}

const isInsidePickle = (real: string, { pickle }: PolicyPlaces): boolean => real === pickle || real.startsWith(`${pickle}\\`);

export interface JudgeDeps {
  places: PolicyPlaces;
  lookup: Lookup;
  /** 없으면 `pc_run` 은 아직 할 수 없는 일이다. */
  commands?: CommandJudge;
  /** 없으면 `browser_*` 는 아직 할 수 없는 일이다. */
  addresses?: AddressJudge;
}

const unavailable = (): Verdict => blocked('bad_input', '이 PC 프로그램은 아직 할 수 없는 일이에요.');

/** PC 프로그램의 판정. 모르면 막거나 묻는다. */
export function createJudge({ places, lookup, commands, addresses }: JudgeDeps): Judge {
  return async (query) => {
    const { tool, input } = query;
    if (isFileTool(tool)) {
      const found = await resolveTarget(String(input.path), places, lookup);
      return found.kind === 'block' ? found : judgeFile(query, found, places);
    }
    if (tool === 'pc_info') return ask(outsideRead(query), places.pickle);
    if (tool === 'pc_run') {
      if (!commands) return unavailable();
      const found = await commands(query);
      if (found.kind === 'block') return found;
      // shell 은 읽기처럼 보여도 「필요할 때만」·오염 전에만 바로 돈다.
      const floor: AskReason[] = unreleased(query) ? ['tainted'] : query.level !== 'ask_when_needed' ? ['level'] : [];
      return ask([...floor, ...found.reasons], found.folder);
    }
    if (!addresses) return unavailable();
    // 주문·보내기는 지금의 `ask_permission` 이 묻는다.
    return tool === 'browser_open' ? addresses(query) : { kind: 'run' };
  };
}
