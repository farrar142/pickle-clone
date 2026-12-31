import { SCREEN_EFFECTS, SCREEN_KEYS, SCREEN_LIMITS, SCREEN_TYPE_MODES } from './screen.js';

/** 화면 도구(명세 10 §6). `screen_capture`·`screen_click` 은 그림을 보는 모델에게만 준다. */
export const SCREEN_TOOLS = ['screen_windows', 'screen_use', 'screen_read', 'screen_press', 'screen_type', 'screen_key', 'screen_capture', 'screen_click', 'screen_scroll'] as const;
export type ScreenToolName = (typeof SCREEN_TOOLS)[number];
export const isScreenTool = (name: unknown): name is ScreenToolName => (SCREEN_TOOLS as readonly unknown[]).includes(name);

/** PC 에 시키는 도구(명세 08 §7). `file_write` 는 worker 가 `pc_write` 로 바꿔 보낸다. */
export const PC_TOOLS = [
  'pc_list', 'pc_read', 'pc_search', 'pc_info', 'pc_write', 'pc_delete', 'pc_send_file', 'pc_run',
  'browser_open', 'browser_click', 'browser_type', 'browser_read', 'browser_screenshot',
  /** 「직접 하기」: 피클 창을 앞으로 올리고 다음 호출까지 주소를 묻지 않는다. 모델에는 `request_takeover` 로 보인다. */
  'browser_takeover',
  /** 사용자가 열어 둔 탭(§6 「내 탭」): 목록, 대상으로 삼기, 앞으로 가져오기, 닫기. */
  'browser_tabs', 'browser_use_tab', 'browser_show_tab', 'browser_close_tabs',
  ...SCREEN_TOOLS,
] as const;
export type PcToolName = (typeof PC_TOOLS)[number];
export const isPcTool = (name: unknown): name is PcToolName => (PC_TOOLS as readonly unknown[]).includes(name);

export const PC_INFO_KINDS = ['processes', 'programs', 'disks', 'system'] as const;

export const PC_LIMITS = {
  /** `pc_write` 내용(UTF-8 바이트). */
  writeBytes: 1_000_000,
  /** 이보다 긴 쓰기는 승인 대상이면 거절한다(글자 수). */
  approvableWriteChars: 100_000,
  commandChars: 4000,
  explainChars: 200,
  defaultTimeoutSeconds: 120,
  maxTimeoutSeconds: 600,
  /** `pc_read` 가 읽는 파일, `pc_send_file` 이 보내는 파일. */
  fileBytes: 10 * 1024 * 1024,
  /** 내 탭 목록과 한 번에 닫는 수. */
  tabList: 200,
  tabClose: 100,
  /** 목록·카드에 싣는 제목과 주소(출처와 경로)의 글자 수. */
  tabTitle: 80,
  tabUrl: 200,
  /** `pc_run` 에 넣는 비밀 값의 수와 항목 이름. */
  secrets: 5,
  secretName: 80,
} as const;

/** `pc_run` 에 넣는 비밀 하나: 금고 항목의 이름과 그 값을 담을 환경 변수. 값은 입력에 없다. */
export type PcSecretInput = { name: string; env: string };

/** 명령이 도는 방식을 바꾸는 환경 변수에는 넣지 않는다. */
const RESERVED_ENV = /^(PICKLE_|PC_|NODE_|DOTNET_|COR_|PS)|^(PATH|PATHEXT|COMSPEC|SYSTEMROOT|SYSTEMDRIVE|WINDIR|TEMP|TMP|HOME|HOMEDRIVE|HOMEPATH|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY|NO_PROXY)$/;
export const isSecretEnvName = (name: string): boolean => /^[A-Z][A-Z0-9_]{0,63}$/.test(name) && !RESERVED_ENV.test(name);

/** `pc_run` 이 비밀 값을 넣는가. */
export const secretInputs = (input: unknown): PcSecretInput[] => {
  const secrets = (input as { secrets?: unknown } | null)?.secrets;
  return Array.isArray(secrets) ? (secrets as PcSecretInput[]) : [];
};

/** 비밀 값을 넣은 일에는 주지 않는 도구: 값이 그림이나 파일째 밖으로 나간다. */
export const SECRET_BLOCKED_TOOLS: ReadonlySet<string> = new Set(['pc_send_file', 'screen_capture', 'browser_screenshot']);

interface Field {
  /** `tabs` 는 `PcTabInput` 의, `secrets` 는 `PcSecretInput` 의 목록이다. `min`·`max` 는 개수. */
  type: 'string' | 'integer' | 'boolean' | 'tabs' | 'secrets';
  required?: boolean;
  /** 글은 글자 수, 수는 값의 상한. */
  max?: number;
  min?: number;
  oneOf?: readonly string[];
}

/** 탭 번호는 PC 프로그램이 매긴 값이다(크롬의 `tabId` 가 아니다). */
const TAB: Field = { type: 'integer', required: true, min: 1 };

const PATH: Field = { type: 'string', required: true, min: 1, max: 4096 };

/** 마지막 `screen_read` 가 매긴 요소, `screen_capture` 가 매긴 그림. */
const REF: Field = { type: 'string', required: true, min: 1, max: 64 };
const EFFECT: Field = { type: 'string', required: true, oneOf: SCREEN_EFFECTS };
/** 그림 좌표. */
const POINT: Field = { type: 'integer', min: 0, max: 16_384 };

/** 도구마다 받는 칸. 여기에 없는 칸이 든 입력은 거절한다: 카드에 안 보이는 칸에 서명하지 않는다. */
export const PC_TOOL_FIELDS: Record<PcToolName, Record<string, Field>> = {
  pc_list: { path: PATH },
  pc_read: { path: PATH, offset: { type: 'integer', min: 0 } },
  pc_search: { path: PATH, name: { type: 'string', max: 260 }, text: { type: 'string', max: 1000 } },
  pc_info: { kind: { type: 'string', required: true, oneOf: PC_INFO_KINDS } },
  pc_write: { path: PATH, content: { type: 'string', required: true }, append: { type: 'boolean' } },
  pc_delete: { path: PATH },
  pc_send_file: { path: PATH },
  pc_run: {
    command: { type: 'string', required: true, min: 1, max: PC_LIMITS.commandChars },
    explain: { type: 'string', required: true, max: PC_LIMITS.explainChars },
    cwd: { type: 'string', min: 1, max: 4096 },
    timeout: { type: 'integer', min: 1, max: PC_LIMITS.maxTimeoutSeconds },
    secrets: { type: 'secrets', min: 1, max: PC_LIMITS.secrets },
  },
  browser_open: { url: { type: 'string', required: true, min: 1, max: 8192 } },
  browser_click: { ref: { type: 'string', required: true, max: 64 } },
  browser_type: { ref: { type: 'string', required: true, max: 64 }, text: { type: 'string', required: true, max: 20_000 }, submit: { type: 'boolean' } },
  browser_read: { scope: { type: 'string', max: 64 } },
  browser_screenshot: {},
  browser_takeover: {},
  browser_tabs: { query: { type: 'string', max: 200 } },
  browser_use_tab: { tab: TAB },
  browser_show_tab: { tab: TAB },
  browser_close_tabs: { tabs: { type: 'tabs', required: true, min: 1, max: PC_LIMITS.tabClose } },
  screen_windows: {},
  screen_use: { window: { type: 'integer', required: true, min: 1 } },
  screen_read: {},
  screen_press: { ref: REF, effect: EFFECT },
  screen_type: { ref: REF, text: { type: 'string', required: true, max: SCREEN_LIMITS.typeChars }, mode: { type: 'string', required: true, oneOf: SCREEN_TYPE_MODES }, effect: EFFECT },
  screen_key: { key: { type: 'string', required: true, oneOf: SCREEN_KEYS }, effect: EFFECT },
  screen_capture: {},
  screen_click: { capture: REF, x: { ...POINT, required: true }, y: { ...POINT, required: true }, count: { type: 'integer', min: 1, max: 2 }, effect: EFFECT },
  /** `ref` 이거나 `capture`·`x`·`y`. `amount` 는 아래가 양수. */
  screen_scroll: { ref: { ...REF, required: false }, capture: { ...REF, required: false }, x: POINT, y: POINT, amount: { type: 'integer', required: true, min: -SCREEN_LIMITS.scroll, max: SCREEN_LIMITS.scroll } },
};

/** 닫을 탭 하나. PC 는 `tab` 만 믿고, 카드에는 자기가 본 제목·주소를 싣는다. */
export type PcTabInput = { tab: number; title?: string; url?: string };

export type PcInput = Record<string, string | number | boolean | PcTabInput[] | PcSecretInput[]>;

/** 모델이 옮겨 적은 제목·주소. 목록이 준 것보다 넉넉히 받는다. */
const TAB_TEXT: Record<string, number> = { title: 400, url: 800 };

function checkTabs(v: unknown, f: Field): string | null {
  if (!Array.isArray(v)) return 'tabs 는 목록이어야 한다';
  if (v.length < (f.min ?? 0) || v.length > (f.max ?? Infinity)) return `tabs 는 ${f.min}개에서 ${f.max}개까지다`;
  const seen = new Set<number>();
  for (const item of v as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return 'tabs 의 항목은 객체여야 한다';
    const { tab, ...rest } = item as Record<string, unknown>;
    if (!Number.isSafeInteger(tab) || (tab as number) < 1) return 'tabs 의 tab 은 1 이상의 정수여야 한다';
    if (seen.has(tab as number)) return `tabs 에 같은 탭이 두 번 있다: ${tab}`;
    seen.add(tab as number);
    for (const [key, text] of Object.entries(rest)) {
      if (!Object.hasOwn(TAB_TEXT, key)) return `tabs 의 모르는 칸: ${key}`;
      if (typeof text !== 'string' || !text.isWellFormed() || text.length > TAB_TEXT[key]!) return `tabs 의 ${key} 가 틀렸다`;
    }
  }
  return null;
}

function checkSecrets(v: unknown, f: Field): string | null {
  if (!Array.isArray(v)) return 'secrets 는 목록이어야 한다';
  if (v.length < (f.min ?? 0) || v.length > (f.max ?? Infinity)) return `secrets 는 ${f.min}개에서 ${f.max}개까지다`;
  const seen = new Set<string>();
  for (const item of v as unknown[]) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return 'secrets 의 항목은 객체여야 한다';
    const { name, env, ...rest } = item as Record<string, unknown>;
    if (Object.keys(rest).length > 0) return `secrets 의 모르는 칸: ${Object.keys(rest)[0]}`;
    if (typeof name !== 'string' || !name.isWellFormed() || !name || name.length > PC_LIMITS.secretName) return 'secrets 의 name 이 틀렸다';
    if (typeof env !== 'string' || !isSecretEnvName(env)) return 'secrets 의 env 는 대문자·숫자·밑줄로 적고 시스템이 쓰는 이름은 쓰지 않는다';
    if (seen.has(env)) return `secrets 에 같은 env 가 두 번 있다: ${env}`;
    seen.add(env);
  }
  return null;
}

/** 잘못된 입력은 실행하지 않고 까닭을 돌려준다. 맞으면 null. */
export function checkPcInput(tool: PcToolName, input: unknown): string | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return '입력이 객체가 아니다';
  const fields = PC_TOOL_FIELDS[tool];
  const o = input as Record<string, unknown>;
  for (const key of Object.keys(o)) if (o[key] !== undefined && !Object.hasOwn(fields, key)) return `모르는 칸: ${key}`;
  for (const [key, f] of Object.entries(fields)) {
    const v = o[key];
    if (v === undefined) {
      if (f.required) return `빠진 칸: ${key}`;
      continue;
    }
    if (f.type === 'tabs' || f.type === 'secrets') {
      const wrong = f.type === 'tabs' ? checkTabs(v, f) : checkSecrets(v, f);
      if (wrong) return wrong;
    } else if (f.type === 'integer') {
      if (!Number.isSafeInteger(v)) return `${key} 는 정수여야 한다`;
      if ((v as number) < (f.min ?? -Infinity) || (v as number) > (f.max ?? Infinity)) return `${key} 가 범위를 벗어났다`;
    } else if (typeof v !== f.type) {
      return `${key} 의 꼴이 틀렸다`;
    } else if (typeof v === 'string') {
      if (!v.isWellFormed()) return `${key} 에 깨진 글자가 있다`;
      if (v.length < (f.min ?? 0) || v.length > (f.max ?? Infinity)) return `${key} 의 길이가 범위를 벗어났다`;
      if (f.oneOf && !f.oneOf.includes(v)) return `${key} 는 ${f.oneOf.join('·')} 가운데 하나다`;
    }
  }
  if (tool === 'screen_scroll') {
    const point = [o.capture, o.x, o.y].filter((v) => v !== undefined).length;
    if (o.ref === undefined ? point !== 3 : point !== 0) return 'ref 하나이거나 capture·x·y 셋이다';
  }
  if (tool === 'pc_write' && Buffer.byteLength(o.content as string, 'utf8') > PC_LIMITS.writeBytes) return `content 가 너무 크다(최대 ${PC_LIMITS.writeBytes}바이트)`;
  return null;
}
