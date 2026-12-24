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
] as const;
export type AskReason = (typeof ASK_REASONS)[number];

export const BLOCK_CODES = ['secret_path', 'program_folder', 'network_path', 'bad_path', 'bad_input', 'too_large'] as const;
export type BlockCode = (typeof BLOCK_CODES)[number];

/** 판정: 바로·물음·막음(명세 08 §8). PC 프로그램만 한다. */
export type Verdict =
  | { kind: 'run' }
  /** `folder` 는 카드에 보이고 서명에 담는 작업 폴더. */
  | { kind: 'ask'; reasons: AskReason[]; folder: string }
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
  /** 이 일의 바깥 글을 폰이 풀었다: 바깥 글 때문에는 묻지 않는다. 새 사이트·집 안 주소·실행 파일의 물음은 그대로다. */
  released?: boolean;
}

export type Judge = (query: JudgeQuery) => Verdict | Promise<Verdict>;
