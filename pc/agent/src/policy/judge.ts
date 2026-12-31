// §8 판정 표. 표를 가르는 함수는 순수하고, 파일 시스템 사실·명령·주소는 밖에서 끼워 넣는다.
import { win32 } from 'node:path';
import { isScreenTool, PC_LIMITS, secretInputs, type AskReason, type Judge, type JudgeQuery, type PcToolName, type Verdict } from '@pickle/pc-protocol';
import { isHome } from './addresses.js';
import { isExecutablePath, makesHwp, protectedPath, type PolicyPlaces } from './rules.js';
import { tabTarget, type TabApprovals, type TabFacts, type UserTabs } from './tabs.js';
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
  /** 없으면 내 탭 도구는 아직 할 수 없는 일이다. */
  tabs?: { tabs: UserTabs; approvals: TabApprovals; resolve?: (host: string) => Promise<string[]> };
  /** 없으면 `screen_*` 는 할 수 없는 일이다. */
  screen?: Judge;
}

const TAB_TOOLS: readonly PcToolName[] = ['browser_tabs', 'browser_use_tab', 'browser_show_tab', 'browser_close_tabs'];

const unavailableTab = (reason = '그 탭은 다룰 수 없어요. 목록을 다시 확인해 주세요.'): Verdict => ({ kind: 'block', code: 'tab_unavailable', reason });

/** 판정 표의 내 탭에 붙기·다루기. 붙어 있어도 호출마다 지금 주소를 본다. */
async function judgeTab(query: JudgeQuery, facts: TabFacts, { approvals, resolve }: NonNullable<JudgeDeps['tabs']>): Promise<Verdict> {
  if (facts.unusable) return unavailableTab(facts.why ?? '이 화면은 읽거나 누를 수 없어요.');
  const { taskId, level } = query;
  if (facts.from !== undefined) approvals.inherit(taskId, facts.from, facts.tab, facts.url);
  const reasons: AskReason[] = [];
  if (level === 'ask_always' && !approvals.attached(taskId, facts.tab, facts.url)) reasons.push('use_tab', ...(unreleased(query) ? (['tainted'] as const) : []));
  if (!approvals.home(taskId, facts.url)) {
    for (const url of [facts.url, ...facts.frames]) {
      if (!(await isHome(url, resolve))) continue;
      reasons.push('local_address');
      break;
    }
  }
  return reasons.length ? { kind: 'ask', reasons, folder: '', targets: [tabTarget(facts)] } : { kind: 'run' };
}

/** 판정 표의 내 탭 줄. 피클 탭의 일이면 null. */
async function judgeTabs(query: JudgeQuery, deps: NonNullable<JudgeDeps['tabs']>): Promise<Verdict | null> {
  const { tool, input, taskId } = query;
  const { tabs } = deps;
  const off: Verdict = { kind: 'block', code: 'tabs_off', reason: '이 PC 에서 「내 탭 다루기」를 꺼 두었어요.' };
  if (TAB_TOOLS.includes(tool)) {
    if (!tabs.enabled()) return off;
    if (tool === 'browser_tabs') return { kind: 'run' };
    if (tool === 'browser_close_tabs') {
      const found: TabFacts[] = [];
      for (const { tab } of input.tabs as { tab: number }[]) {
        const facts = await tabs.find(tab);
        if (!facts) return unavailableTab();
        found.push(facts);
      }
      if (found.every((t) => t.pickle)) return { kind: 'run' };
      return { kind: 'ask', reasons: ['close_tabs', ...(unreleased(query) ? (['tainted'] as const) : [])], folder: '', targets: found.map(tabTarget) };
    }
    const facts = await tabs.find(Number(input.tab));
    if (!facts) return unavailableTab();
    return tool === 'browser_show_tab' || facts.pickle ? { kind: 'run' } : judgeTab(query, facts, deps);
  }
  // `browser_open` 은 늘 피클 탭에서 연다.
  if (tool === 'browser_open') return null;
  const current = await tabs.current(taskId);
  if (current === null) return null;
  if (!tabs.enabled()) return off;
  return current === 'gone' ? unavailableTab('그 탭이 닫혔어요.') : judgeTab(query, current, deps);
}

const unavailable = (): Verdict => blocked('bad_input', '이 PC 프로그램은 아직 할 수 없는 일이에요.');

/** PC 프로그램의 판정. 모르면 막거나 묻는다. */
export function createJudge({ places, lookup, commands, addresses, tabs, screen }: JudgeDeps): Judge {
  return async (query) => {
    const { tool, input } = query;
    // 화면 도구는 아래의 「바로」로 흘러가지 않게 여기서 끝낸다.
    if (isScreenTool(tool)) return screen ? screen(query) : unavailable();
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
      return ask([...(secretInputs(input).length > 0 ? ['secrets' as const] : []), ...floor, ...found.reasons], found.folder);
    }
    if (!addresses) return unavailable();
    if (tabs) {
      const found = await judgeTabs(query, tabs);
      if (found) return found;
    } else if (TAB_TOOLS.includes(tool)) return unavailable();
    // 주문·보내기는 지금의 `ask_permission` 이 묻는다.
    return tool === 'browser_open' ? addresses(query) : { kind: 'run' };
  };
}
