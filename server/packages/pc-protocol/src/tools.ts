/** PC 에 시키는 도구(명세 08 §7). `file_write` 는 worker 가 `pc_write` 로 바꿔 보낸다. */
export const PC_TOOLS = [
  'pc_list', 'pc_read', 'pc_search', 'pc_info', 'pc_write', 'pc_delete', 'pc_send_file', 'pc_run',
  'browser_open', 'browser_click', 'browser_type', 'browser_read', 'browser_screenshot',
  /** 「직접 하기」: 피클 창을 앞으로 올리고 다음 호출까지 주소를 묻지 않는다. 모델에는 `request_takeover` 로 보인다. */
  'browser_takeover',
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
} as const;

interface Field {
  type: 'string' | 'integer' | 'boolean';
  required?: boolean;
  /** 글은 글자 수, 수는 값의 상한. */
  max?: number;
  min?: number;
  oneOf?: readonly string[];
}

const PATH: Field = { type: 'string', required: true, min: 1, max: 4096 };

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
  },
  browser_open: { url: { type: 'string', required: true, min: 1, max: 8192 } },
  browser_click: { ref: { type: 'string', required: true, max: 64 } },
  browser_type: { ref: { type: 'string', required: true, max: 64 }, text: { type: 'string', required: true, max: 20_000 }, submit: { type: 'boolean' } },
  browser_read: { scope: { type: 'string', max: 64 } },
  browser_screenshot: {},
  browser_takeover: {},
};

export type PcInput = Record<string, string | number | boolean>;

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
    if (f.type === 'integer') {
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
  if (tool === 'pc_write' && Buffer.byteLength(o.content as string, 'utf8') > PC_LIMITS.writeBytes) return `content 가 너무 크다(최대 ${PC_LIMITS.writeBytes}바이트)`;
  return null;
}
