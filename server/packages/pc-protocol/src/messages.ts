import type { AskReason, BlockCode, PcLevel, PcTab } from './judgment.js';
import { isScreenCard, type PcAppView, type ScreenCard } from './screen.js';
import type { SignedCap } from './signing.js';
import { PC_LIMITS, type PcInput, type PcToolName } from './tools.js';

/** `GET /v1/pc/ws?pc={pcId}` 의 글 프레임(JSON). 서버가 받는 프레임은 64KB 를 넘지 않는다. */
export const WS_PATH = '/v1/pc/ws';
/** 이보다 큰 결과(`PcResult` 의 UTF-8 JSON)는 WebSocket 대신 `POST /v1/pc/uploads/{uploadId}`(`application/octet-stream`)로 올린다. */
export const INLINE_RESULT_LIMIT = 32 * 1024;
export const UPLOAD_LIMIT = 16 * 1024 * 1024;
/** 연결이 끊긴 요청을 다시 붙기를 기다리는 시간. 넘으면 `offline` 이다. */
export const RECONNECT_GRACE_MS = 2 * 60 * 1000;

export const CLOSE = {
  unauthorized: 4401,
  revoked: 4403,
  authTimeout: 4408,
  /** 같은 PC 가 다시 접속해 앞 연결을 닫는다. */
  replaced: 4409,
  upgradeRequired: 4426,
} as const;

/** 요청 하나(명세 08 §8 의 그림). */
export interface PcCall {
  /** 요청 id. 답과 멈춤이 이 값을 가리킨다. */
  id: string;
  taskId: string;
  /** `task_steps.seq`. PC 는 (taskId, seq, 입력 해시)마다 한 번만 실행한다. */
  seq: number;
  tool: PcToolName;
  input: PcInput;
  /** 서버가 말한 수준(전화에서 온 일의 낮춤이 들어간 값). */
  level: PcLevel;
  tainted: boolean;
  /** 서버가 아는 「PC 파일 읽음」(§10). */
  pcRead?: boolean;
  /** 이 일이 실은 바깥 글 가운데 가장 새것의 번호(서버가 읽은 시각, ms). 없으면 PC 는 푼 것으로 보지 않는다. */
  outside?: number;
  /** 물음에 대한 폰의 서명. */
  approval?: PcApproval;
  /** `input.secrets` 의 값(환경 변수 이름 → 값). 승인과 함께만 온다. PC 는 디스크에 두지 않는다. */
  env?: Record<string, string>;
}

export interface PcApproval {
  nonce: string;
  signature: string;
}

export interface PcAsk {
  nonce: string;
  /** epoch ms. */
  expiresAt: number;
  folder: string;
  reasons: AskReason[];
  /** 내 탭 카드의 대상. 있으면 앱은 이것으로 카드를 그리고 서명에 담는다. */
  targets?: PcTab[];
  /** 「실행」이 여기까지의 바깥 글을 푼다. 폰의 서명에 담는다. */
  outside?: number;
  /** 화면 도구의 카드(명세 10). 있으면 서명 글은 `appGrantMessage`·`screenActMessage` 다. */
  screen?: ScreenCard;
  /** `screen.preview` 의 그림(base64). API 가 떼어 메모리에만 두고 worker 에는 가지 않는다(명세 10 §9). */
  previewData?: string;
}

export interface PcOutput {
  /** 모델에게 돌려줄 글. PC 가 가린 뒤의 것. */
  text: string;
  label?: string;
  image?: { mime: string; data: string };
  /** `pc_send_file` 의 파일(base64). */
  file?: { name: string; mime: string; data: string };
  /** 브라우저 도구가 끝난 뒤의 주소. */
  pageUrl?: string;
  receipts?: string[];
  exitCode?: number;
  truncated?: boolean;
  /** `browser_close_tabs` 가 닫은 수. */
  closed?: number;
  /** 화면 도구가 다룬 프로그램 이름. */
  program?: string;
}

export const REJECT_CODES = ['bad_signature', 'expired', 'unknown_nonce', 'seq_mismatch', 'stopped'] as const;
export type RejectCode = (typeof REJECT_CODES)[number];

/**
 * PC 의 답. 모든 답이 `tainted`·`pcRead` 를 싣고, worker 는 켜진 것을 `tasks.tainted`·`tasks.pc_read` 에 저장한다.
 * `read` 는 이번 실행이 바깥 글을 새로 읽었는가(`tainted` 인데 false 면 탭 제목·주소만 본 것이다). 싣지 않는 옛 PC 는 `tainted` 를 새로 읽은 것으로 본다.
 */
export type PcResult = { tainted: boolean; pcRead?: boolean; read?: boolean } & (
  | { status: 'done'; ok: boolean; output: PcOutput }
  | { status: 'ask'; ask: PcAsk }
  | { status: 'blocked'; code: BlockCode; reason: string }
  /** 서명·순번이 맞지 않아 실행하지 않았거나 멈췄다. */
  | { status: 'rejected'; code: RejectCode; reason: string }
  /** 시작한 적은 있는데 결과를 모른다. 다시 실행하지 않는다. */
  | { status: 'unknown' }
  /** 화면 도구만: 사용자가 만졌거나(`user`) PC 가 잠겨(`locked`) 멈췄다. `typed` 는 그때까지 적은 글자 수. */
  | { status: 'paused'; why: 'user' | 'locked'; typed?: number }
);

export type ServerFrame =
  | { type: 'challenge'; nonce: string }
  /** 접속이 받아들여졌다. `cap` 은 서버가 가진 마지막 상한. */
  /** `screen` 은 서버가 화면 조작을 안다는 뜻이다. PC 는 이것을 본 때에만 `screen_*`·`apps` 프레임을 보낸다. */
  | { type: 'ready'; cap: SignedCap | null; screen?: boolean }
  | { type: 'cap'; cap: SignedCap }
  /** 앱에서 끊었다. PC 는 저장한 열쇠를 지운다. */
  | { type: 'revoked' }
  | ({ type: 'request'; uploadId: string } & PcCall)
  | { type: 'cancel'; id: string }
  /** 일이 끝났거나 내려놓았다: 그 일이 붙은 내 탭에서 뗀다. 옛 PC 는 모르는 프레임을 버린다. */
  | { type: 'release'; taskId: string }
  /** 다루는 프로그램의 목록을 달라, 하나를 거둬라. `nonce` 는 앱이 만든 것. */
  | { type: 'apps_list'; id: string }
  | { type: 'app_revoke'; id: string; appId: string; nonce: string };

export type AgentFrame =
  | { type: 'auth'; pcId: string; signature: string; version: string }
  /** `INLINE_RESULT_LIMIT` 를 넘는 결과는 이 프레임 대신 `uploadId` 로 올린다(올린 것이 곧 답이다). */
  | { type: 'response'; id: string; result: PcResult }
  /** 이 PC 가 화면을 다룰 수 있는가. */
  | { type: 'screen_capability'; available: boolean }
  /** 손을 뗐다, 잠겼다, PC 에서 멈췄다. 답을 받지 못했을 수 있으면 다시 접속한 뒤 또 보낸다. */
  | { type: 'screen_idle' | 'screen_locked' | 'screen_stopped'; taskId: string }
  | { type: 'apps'; id: string; apps: PcAppView[] }
  /** `signature` 는 PC 열쇠의 `appRevokeMessage`. */
  | { type: 'app_revoked'; id: string; appId: string; signature: string };

const isTargets = (v: unknown): boolean =>
  v === undefined ||
  (Array.isArray(v) && v.length <= PC_LIMITS.tabClose && v.every((t: Partial<PcTab> | null) => Number.isSafeInteger(t?.tab) && typeof t?.title === 'string' && typeof t.url === 'string'));

/** 받은 값이 답의 꼴인가(서버가 PC 를 그대로 믿지 않는다). */
export function isPcResult(v: unknown): v is PcResult {
  const r = v as { status?: unknown; tainted?: unknown; ok?: unknown; output?: { text?: unknown }; ask?: Partial<PcAsk>; code?: unknown; reason?: unknown } | null;
  if (!r || typeof r.tainted !== 'boolean') return false;
  if (r.status === 'done') return typeof r.ok === 'boolean' && typeof r.output?.text === 'string';
  if (r.status === 'ask') return typeof r.ask?.nonce === 'string' && typeof r.ask.folder === 'string' && Number.isSafeInteger(r.ask.expiresAt) && Array.isArray(r.ask.reasons) && isTargets(r.ask.targets) && (r.ask.outside === undefined || Number.isSafeInteger(r.ask.outside)) && (r.ask.screen === undefined || isScreenCard(r.ask.screen)) && (r.ask.previewData === undefined || typeof r.ask.previewData === 'string');
  if (r.status === 'blocked' || r.status === 'rejected') return typeof r.code === 'string' && typeof r.reason === 'string';
  const p = v as { why?: unknown; typed?: unknown };
  if (r.status === 'paused') return (p.why === 'user' || p.why === 'locked') && (p.typed === undefined || Number.isSafeInteger(p.typed));
  return r.status === 'unknown';
}

/** `request` 프레임의 `PcCall` 칸만. */
export function toCall(frame: PcCall): PcCall {
  const { id, taskId, seq, tool, input, level, tainted, pcRead, outside, approval, env } = frame;
  return { id, taskId, seq, tool, input, level, tainted, ...(pcRead ? { pcRead } : {}), ...(outside !== undefined ? { outside } : {}), ...(approval ? { approval } : {}), ...(env ? { env } : {}) };
}

/** 점으로 나눈 판 번호 비교. `version` 이 `min` 보다 낮으면 true. `min` 이 비면 늘 false. */
export function isOlderVersion(version: string, min: string): boolean {
  if (!min) return false;
  const a = version.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i] ?? 0, b[i] ?? 0];
    if (Number.isNaN(x)) return true;
    if (x !== y) return x < y;
  }
  return false;
}
