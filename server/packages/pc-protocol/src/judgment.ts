import type { ScreenCard } from './screen.js';
import type { PcToolName, PcInput } from './tools.js';

/** `@pickle/protocol` 의 자율 수준과 같다(PC 프로그램은 그 패키지에 기대지 않는다). 앞이 더 낮다. */
export const PC_LEVELS = ['ask_always', 'ask_irreversible', 'ask_when_needed'] as const;
export type PcLevel = (typeof PC_LEVELS)[number];
export const isPcLevel = (v: unknown): v is PcLevel => (PC_LEVELS as readonly unknown[]).includes(v);

export const lowestLevel = (...levels: PcLevel[]): PcLevel => PC_LEVELS[Math.min(...levels.map((l) => PC_LEVELS.indexOf(l)))] ?? 'ask_always';

/** 카드에 보이는 「묻는 까닭」. 앱은 모르는 값을 「확인이 필요해요」로 보인다. */
export const ASK_REASONS = [
  /** 자율 수준에 따라 묻는다. */
  'level',
  'delete',
  'overwrite',
  'install',
  'settings',
  'admin',
  /** 바깥 글을 읽은 일. */
  'tainted',
  /** 명령을 읽기·위험으로 가를 수 없다. */
  'unclassified',
  /** 실행·설정 파일을 만든다(「피클」 폴더 안 포함). */
  'executable',
  /** 웹을 읽고 내 PC 파일도 읽은 일이 새 사이트를 연다. */
  'new_site',
  /** `localhost`·집 안 주소를 연다. */
  'local_address',
  /** 사용자가 열어 둔 탭에 붙는다(「매번」). */
  'use_tab',
  /** 사용자가 열어 둔 탭을 닫는다. */
  'close_tabs',
  /** 처음 다루는 프로그램(명세 10 §5). */
  'screen_app',
  /** 보내기·올리기 직전(명세 10 §7). */
  'send',
  'pay',
  /** 링크를 누른다. */
  'link',
  /** 명령에 비밀 값을 넣는다(명세 21 §9). 늘 묻는다. */
  'secrets',
  /** 글을 적은 프로그램에서 이름을 모르는 자리를 누른다. */
  'unnamed',
] as const;
export type AskReason = (typeof ASK_REASONS)[number];

export const BLOCK_CODES = ['secret_path', 'program_folder', 'network_path', 'bad_path', 'bad_input', 'too_large',
  /** 「내 탭 다루기」를 껐다. */
  'tabs_off',
  /** 없는 탭 번호거나 다룰 수 없는 화면. */
  'tab_unavailable',
  /** 화면으로 다루지 않는 프로그램·창·자리. */
  'screen_forbidden',
] as const;
export type BlockCode = (typeof BLOCK_CODES)[number];

/** 카드에 보이고 서명에 담는 탭 하나: PC 가 본 제목과 주소(출처와 경로, 쿼리·조각 없음). */
export interface PcTab {
  tab: number;
  title: string;
  url: string;
}

/** 판정: 바로·물음·막음(명세 08 §8). PC 프로그램만 한다. */
export type Verdict =
  | { kind: 'run' }
  /** `folder` 는 카드에 보이고 서명에 담는 작업 폴더. */
  /** `screen` 은 화면 도구의 카드(명세 10), `preview` 는 그 카드의 창 그림(base64). */
  | { kind: 'ask'; reasons: AskReason[]; folder: string; targets?: PcTab[]; screen?: ScreenCard; preview?: string }
  | { kind: 'block'; code: BlockCode; reason: string };

export interface JudgeQuery {
  taskId: string;
  tool: PcToolName;
  /** `checkPcInput` 을 지난 입력. */
  input: PcInput;
  /** `effectiveLevel` 로 낮춘 값. */
  level: PcLevel;
  /** 서버가 말한 오염과 PC 가 본 오염 가운데 하나라도 켜지면 true. */
  tainted: boolean;
  /** 이 일이 PC 파일을 읽었다(§10). 새 사이트를 열 때의 물음에 쓴다. */
  pcRead?: boolean;
  /** 이 일이 내 탭의 화면을 읽었다(「내 탭 읽음」). 새 사이트를 열 때 `pcRead` 와 같이 친다. PC 만 알고 다음 일로 넘기지 않는다. */
  tabRead?: boolean;
  /** 이 일의 바깥 글을 폰이 풀었다: 바깥 글 때문에는 묻지 않는다. 새 사이트·집 안 주소·실행 파일의 물음은 그대로다. */
  released?: boolean;
  /** 폰의 승인을 싣고 온 요청이다. 화면 판정은 물을 때 잡아 둔 것을 그대로 돌려준다. */
  approving?: boolean;
}

export type Judge = (query: JudgeQuery) => Verdict | Promise<Verdict>;
