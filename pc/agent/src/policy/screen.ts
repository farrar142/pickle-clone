// 화면 조작의 판정(명세 10 §4). `ScreenDriver` 가 준 사실만 보는 순수 함수다.
import { win32 } from 'node:path';
import { appId, type AppGrantCard, type AppIdentity, type JudgeQuery, type ScreenKey, type Verdict } from '@pickle/pc-protocol';
import type { ProgramFacts, ScreenElement, ScreenWindow } from '../screen/driver.js';
import { FORBIDDEN, FORBIDDEN_ITEM, MULTILINE_EDITORS, type ForbiddenKind } from '../screen/forbidden.js';
import { judgeFile, resolveTarget, type Lookup } from './judge.js';
import type { PolicyPlaces } from './rules.js';
import { blocked, type Blocked } from './winPath.js';

/** 설치 판마다 바뀌는 폴더 이름. */
const VERSION_SEGMENT = /^(app-)?\d+(\.\d+){1,3}$/i;

export function identityOf(program: ProgramFacts): AppIdentity | null {
  if (program.packageFamily) return { kind: 'package', family: program.packageFamily.toLowerCase() };
  const path = program.path.toLowerCase();
  if (program.signature === 'valid' && program.signer) {
    return { kind: 'signed', signer: program.signer, path: path.split('\\').map((s) => (VERSION_SEGMENT.test(s) ? '*' : s)).join('\\') };
  }
  return program.signature === 'none' && program.sha256 ? { kind: 'file', path, sha256: program.sha256 } : null;
}

const bare = (name: string): string => name.toLowerCase().replace(/\.mui$/, '').replace(/\.exe$/, '');

const WHY: Record<ForbiddenKind, string> = {
  password: '비밀번호 관리 프로그램은 다루지 않아요.',
  security: '인증서·보안 창은 다루지 않아요.',
  console: '명령 창과 스크립트를 돌리는 프로그램은 화면으로 다루지 않아요. 명령은 pc_run 을 쓰세요.',
  shell: '탐색기와 설정은 화면으로 다루지 않아요. 파일 도구나 명령을 쓰세요.',
  browser: '브라우저는 화면으로 다루지 않아요. browser_ 도구를 쓰세요.',
  mirror: '폰이나 다른 컴퓨터를 비추는 창은 다루지 않아요.',
};

export function forbiddenKind({ program, className }: ScreenWindow): ForbiddenKind | null {
  const names = [program.processName, program.originalName, win32.basename(program.path)].flatMap((n) => (n ? [bare(n)] : []));
  const family = program.packageFamily?.toLowerCase();
  const hit = FORBIDDEN.find(
    (rule) =>
      rule.classes?.includes(className) ||
      names.some((n) => rule.names?.includes(n) || rule.contains?.some((part) => n.includes(part))) ||
      (family !== undefined && rule.packages?.some((prefix) => family.startsWith(prefix))),
  );
  return hit?.kind ?? null;
}

const RANK = { low: 0, medium: 1, high: 2 };

export type WindowVerdict = { kind: 'granted'; app: AppIdentity; appId: string } | { kind: 'ask'; card: AppGrantCard } | Blocked;

/** 창을 다뤄도 되는가: 못 다루는 것은 막고, 허락이 없으면 카드의 값을 만든다. */
export function judgeWindow(window: ScreenWindow, { granted, integrity = 'medium' }: { granted: (appId: string) => boolean; integrity?: ScreenWindow['integrity'] }): WindowVerdict {
  if (RANK[window.integrity] > RANK[integrity]) return blocked('screen_forbidden', '관리자 권한으로 도는 창은 다루지 못해요.');
  const kind = forbiddenKind(window);
  if (kind) return blocked('screen_forbidden', WHY[kind]);
  // 앱 틀만 보이면 속이 설정인지 알 수 없다. 최소화한 스토어 앱이 그렇다.
  if (bare(window.program.processName) === 'applicationframehost') return blocked('screen_forbidden', '어느 앱인지 알 수 없어요. PC 에서 그 창을 펼쳐 주세요.');
  const app = identityOf(window.program);
  if (!app) return blocked('screen_forbidden', '누가 만든 프로그램인지 확인할 수 없어 다루지 않아요.');
  const id = appId(app);
  if (granted(id)) return { kind: 'granted', app, appId: id };
  const { program } = window;
  const publisher = app.kind === 'file' ? '' : (/CN=("[^"]+"|[^,]+)/.exec(program.signer ?? '')?.[1]?.replaceAll('"', '') ?? '');
  return { kind: 'ask', card: { kind: 'app-grant', app, name: program.name, publisher, location: app.kind === 'package' ? '' : program.path } };
}

/** 윈도우의 공용 「열기」·「저장」 대화상자인가. */
export function fileDialog(window: ScreenWindow, elements: readonly ScreenElement[]): { mode: 'open' | 'save'; name: ScreenElement } | null {
  if (window.className !== '#32770') return null;
  const box = (ids: string[]) => elements.find((e) => e.type === 'Edit' && ids.includes(e.automationId ?? ''));
  const save = box(['1001']);
  if (save && elements.some((e) => e.automationId === 'FileNameControlHost')) return { mode: 'save', name: save };
  const open = box(['1148', '1152']);
  return open ? { mode: 'open', name: open } : null;
}

/** 파일 이름 칸에 적을 수 있는 꼴: 드라이브 글자로 시작하는 로컬 절대 경로의 파일 하나. */
export function dialogPath(value: string): string | null {
  if (!/^[A-Za-z]:\\[^\\]/.test(value) || /["*?<>|%\r\n\t]/.test(value) || value.slice(2).includes(':') || /[\\. ]$/.test(value)) return null;
  return win32.normalize(value);
}

export type DialogAction = { do: 'type'; ref: string; text: string } | { do: 'press'; ref: string } | { do: 'key'; key: ScreenKey } | { do: 'click' | 'scroll' };

const DEFAULT_BUTTON = '1';
const CANCEL_BUTTON = '2';
const DIALOG_KEYS: readonly ScreenKey[] = ['Tab', 'Shift+Tab', 'Escape'];

type FileDialog = NonNullable<ReturnType<typeof fileDialog>>;

/** 대화상자에서 그 동작이 누르는 자리. */
function dialogRole(dialog: FileDialog, element: ScreenElement | undefined): 'name' | 'confirm' | 'cancel' | null {
  if (element?.ref === dialog.name.ref) return 'name';
  if (element?.type !== 'Button') return null;
  return element.automationId === DEFAULT_BUTTON ? 'confirm' : element.automationId === CANCEL_BUTTON ? 'cancel' : null;
}

/** 파일 이름 칸의 값으로 열기·저장을 확정하는 동작인가. */
export function confirmsDialog(dialog: FileDialog, action: DialogAction, elements: readonly ScreenElement[]): boolean {
  if (action.do === 'press') return dialogRole(dialog, elements.find((e) => e.ref === action.ref)) === 'confirm';
  if (action.do !== 'key' || action.key !== 'Enter') return false;
  const focused = dialogRole(dialog, elements.find((e) => e.focused));
  return focused === 'name' || focused === 'confirm';
}

/**
 * 파일 대화상자에서 되는 것만 지나보낸다. 확인(기본 단추·Enter)은 지금 칸의 값을 §8·§9 로 판정한다:
 * 저장은 쓰기, 열기는 읽기다.
 */
export async function judgeDialog(
  dialog: NonNullable<ReturnType<typeof fileDialog>>,
  action: DialogAction,
  elements: readonly ScreenElement[],
  { places, lookup, query }: { places: PolicyPlaces; lookup: Lookup; query: Omit<JudgeQuery, 'tool' | 'input'> },
): Promise<Verdict> {
  const refuse = blocked('screen_forbidden', '파일 대화상자에서는 파일 이름 칸에 전체 경로를 적고 확인·취소만 할 수 있어요.');
  const badPath = blocked('screen_forbidden', '파일 이름에는 C:\\ 로 시작하는 파일 하나의 전체 경로를 적어 주세요.');
  const confirm = async (): Promise<Verdict> => {
    const path = dialogPath(dialog.name.value ?? '');
    if (!path) return badPath;
    const target = await resolveTarget(path, places, lookup);
    if (target.kind === 'block') return target;
    if (target.facts.kind === 'dir' || target.facts.kind === 'other') return badPath;
    const tool = dialog.mode === 'save' ? 'pc_write' : 'pc_read';
    return judgeFile({ ...query, tool, input: tool === 'pc_write' ? { path, content: '' } : { path } }, target, places);
  };
  const byRef = (ref: string) => elements.find((e) => e.ref === ref);

  if (action.do === 'type') return dialogRole(dialog, byRef(action.ref)) !== 'name' ? refuse : dialogPath(action.text) ? { kind: 'run' } : badPath;
  if (action.do === 'press') {
    const pressed = dialogRole(dialog, byRef(action.ref));
    return pressed === 'cancel' ? { kind: 'run' } : pressed === 'confirm' ? confirm() : refuse;
  }
  if (action.do !== 'key') return refuse;
  if (DIALOG_KEYS.includes(action.key)) return { kind: 'run' };
  if (action.key !== 'Enter') return refuse;
  const focused = dialogRole(dialog, elements.find((e) => e.focused));
  return focused === 'cancel' ? { kind: 'run' } : focused ? confirm() : refuse;
}

const TEXT_TYPES = ['Edit', 'Document', 'ComboBox'];
/** 줄바꿈 말고의 제어 문자(Tab 포함). */
const CONTROL = /[^\P{Cc}\n]/u;

export type InputAction = { do: 'press'; ref: string } | { do: 'type'; ref: string; text: string };

export type InputVerdict =
  | { kind: 'run' }
  /** 비밀번호 칸이 있는 창에는 적지 않는다: PC 에서 직접 하게 넘긴다. */
  | { kind: 'takeover'; reason: string }
  | Blocked;

/** 마지막 읽기의 요소로 보는 누르기·적기의 제한(명세 10 §4·§6). 보내기 전 판정과는 따로다. */
export function checkInput(action: InputAction, window: ScreenWindow, elements: readonly ScreenElement[]): InputVerdict {
  const element = elements.find((e) => e.ref === action.ref);
  if (!element) return blocked('screen_forbidden', '그 자리가 없어요. 다시 읽어 주세요.');
  if (action.do === 'press') {
    return FORBIDDEN_ITEM.test(`${element.name} ${element.help ?? ''}`) ? blocked('screen_forbidden', '매크로·명령 실행·개발 도구는 열지 않아요.') : { kind: 'run' };
  }
  if (elements.some((e) => e.password)) return { kind: 'takeover', reason: '비밀번호 칸이 있는 창이라 PC 에서 직접 해 주세요.' };
  if (!TEXT_TYPES.includes(element.type)) return blocked('screen_forbidden', '글 칸에만 적을 수 있어요.');
  const text = action.text.replaceAll('\r\n', '\n');
  if (CONTROL.test(text)) return blocked('screen_forbidden', '줄바꿈 말고의 제어 문자는 적지 못해요.');
  if (text.includes('\n') && !MULTILINE_EDITORS.includes(bare(window.program.processName))) {
    return blocked('screen_forbidden', '여기서는 줄바꿈을 적지 않아요. Enter 는 screen_key 로 누르세요.');
  }
  return { kind: 'run' };
}
