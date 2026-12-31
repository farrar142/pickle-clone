import type { ModelMessage } from 'ai';
import { isScreenTool } from '@pickle/pc-protocol';

/** 이어갈 이력(`ResumeState.messages`)의 크기 상한. */
export const RESUME_LIMIT_BYTES = 200 * 1024;
const LONG_RESULT = 2_000;
const KEEP_RECENT = 2;
const OMITTED = '(줄임)';

type Part = Record<string, unknown> & { type: string };
type Result = Part & { output: { type: string; value: unknown } };

const size = (messages: ModelMessage[]): number => Buffer.byteLength(JSON.stringify(messages));

/**
 * 이어갈 이력을 줄인다(둘째 조각 명세 §7): 이미지는 빼고, 긴 도구 결과는 최근 두 개를 빼고 앞 2,000자만 남기고,
 * 그래도 [limit] 를 넘으면 오래된 도구 결과부터, 다음으로 오래된 도구 입력의 긴 글부터 「(줄임)」으로 바꾼다. 원본은 고치지 않는다.
 */
export function shrinkHistory(source: ModelMessage[], limit = RESUME_LIMIT_BYTES): ModelMessage[] {
  const messages = structuredClone(source);
  const parts = messages.flatMap((m) => (Array.isArray(m.content) ? (m.content as unknown as Part[]) : []));
  const results = parts.filter((p): p is Result => p.type === 'tool-result');
  for (const r of results) {
    if (r.output.type !== 'content') continue;
    const text = (r.output.value as Part[]).filter((v) => v.type === 'text').map((v) => String(v.text));
    r.output = { type: 'text', value: text.join('\n') };
  }
  for (const r of results.slice(0, -KEEP_RECENT)) {
    if (typeof r.output.value === 'string' && r.output.value.length > LONG_RESULT) r.output.value = r.output.value.slice(0, LONG_RESULT);
  }
  let bytes = size(messages);
  for (const r of results) {
    if (bytes <= limit) return messages;
    r.output = { type: r.output.type, value: OMITTED };
    bytes = size(messages);
  }
  for (const p of parts) {
    if (bytes <= limit) break;
    if (p.type !== 'tool-call' || !p.input || typeof p.input !== 'object') continue;
    const input = p.input as Record<string, unknown>;
    for (const [key, v] of Object.entries(input)) if (typeof v === 'string' && v.length > LONG_RESULT) input[key] = OMITTED;
    bytes = size(messages);
  }
  return messages;
}

const OPEN_RECORD = /^(\[입력 카드\][^\n]*|\[기록\] (?:작업|허락) [^\n]*?) — (?:입력을 기다리는 중|답을 기다리는 중|허락 대기|진행 중|준비 중)(?=$|\.)/gm;

/**
 * 넘겨받은 이력은 맡은 때에서 멈춰 있다. 그때 안 끝난 카드의 상태를 지금 것처럼 말하지 않게 바꾼다(#307).
 * 지금 기다리는 일은 시스템 프롬프트가 모델을 부를 때마다 다시 읽는다. 원본은 고치지 않는다.
 */
export function asOfHandoff(messages: ModelMessage[]): ModelMessage[] {
  return messages.map((m) => (m.role === 'assistant' && typeof m.content === 'string' ? { ...m, content: m.content.replace(OPEN_RECORD, '$1 — 이 일을 맡을 때는 안 끝났음(지금 상태는 다를 수 있음)') } : m));
}

export interface DoneStep {
  tool: string;
  label: string;
  input: unknown;
}

/** 재개 때 도구 결과 뒤에 붙는 사용자 말(명세 §8): 브라우저는 비었고, 지나온 길은 이렇다. */
export function resumeNotice(steps: DoneStep[], o: { input?: boolean; drove?: boolean; computer?: boolean } = {}): string {
  const url = (s: DoneStep): string | null => {
    const u = s.tool === 'browser_open' ? (s.input as { url?: unknown } | null)?.url : undefined;
    return typeof u === 'string' ? u : null;
  };
  const done = steps.map((s) => (url(s) ? `${s.label} (${url(s)})` : s.label));
  const last = steps.map(url).filter((u) => u !== null).at(-1);
  const answered = '사용자의 답은 위 도구 결과와 같다.';
  const same = '같은 허락을 다시 묻지 않는다. 답이 거절이면 그 동작은 하지 않는다.';
  // 컴퓨터를 쓴 적 없는 작업에는 새로 켜진 컴퓨터도 브라우저도 없다.
  if (o.computer === false) return ['[재개] 멈췄던 작업을 이어 간다.', `지금까지 한 일: ${done.join(' → ') || '없음'}`, `${answered} 그 답에 맞게 이어 간다. ${same}`].join('\n');
  return [
    '[재개] 컴퓨터가 새로 켜졌다. 브라우저는 빈 상태이고 장바구니·입력 중인 내용 같은 페이지 상태는 사라졌고, 로그인은 다시 해야 할 수 있다. /workspace 의 파일은 그대로 남아 있다.',
    `지금까지 한 일: ${done.join(' → ') || '없음'}`,
    ...(last ? [`마지막으로 보던 주소: ${last}`] : []),
    ...(o.input ? ['입력하던 화면까지 다시 간다. 앞에서 읽은 ref 는 쓸 수 없으니 browser_read 로 다시 읽는다.'] : []),
    ...(o.drove ? ['사용자가 직접 조작해 둔 것은 새 화면에 없다. 직접 해야 하는 화면(캡차 등)이 다시 나오면 다시 직접 해 주셔야 한다고 알리고 request_takeover 를 다시 부른다.'] : []),
    '컴퓨터가 새로 켜진 것과 장바구니가 비어 다시 담은 것은 내부 사정이다. 결과가 달라지지 않으면 답에서 말하지 않고, 품절·가격 변화·못 한 일처럼 결과에 영향이 있을 때만 말한다.',
    '사용자의 답은 위 도구 결과와 같다. 그 답에 맞게 필요한 화면까지 다시 가서 이어 간다. 같은 허락을 다시 묻지 않는다. 답이 거절이면 그 동작은 하지 않는다.',
  ].join('\n');
}

/** 저장하는 이력에 남기지 않는 화면 도구의 결과(명세 10 §9). 다시 이은 작업은 새로 읽는다. */
export const SCREEN_HIDDEN = '(화면 내용)';
export const PAST_SCREEN = '(지난 화면)';
/** 모델에게 다시 싣는 창 그림의 수. */
const SCREEN_IMAGES_KEPT = 2;

const toolResults = (messages: ModelMessage[]): Array<Result & { toolName: string }> =>
  messages.flatMap((m) => (Array.isArray(m.content) ? (m.content as unknown as Part[]) : [])).filter((p): p is Result & { toolName: string } => p.type === 'tool-result');

export function hideScreen(source: ModelMessage[]): ModelMessage[] {
  const messages = structuredClone(source);
  for (const r of toolResults(messages)) if (isScreenTool(r.toolName)) r.output = { type: 'text', value: SCREEN_HIDDEN };
  return messages;
}

/** 최근 두 장을 뺀 창 그림은 모델에게 다시 싣지 않는다. */
export function recentScreens(source: ModelMessage[]): ModelMessage[] {
  const shots = (messages: ModelMessage[]) => toolResults(messages).filter((r) => isScreenTool(r.toolName) && r.output.type === 'content');
  if (shots(source).length <= SCREEN_IMAGES_KEPT) return source;
  const messages = structuredClone(source);
  for (const r of shots(messages).slice(0, -SCREEN_IMAGES_KEPT)) r.output = { type: 'text', value: PAST_SCREEN };
  return messages;
}

/** 이 작업이 화면 도구를 불렀는가. */
export const calledScreen = (messages: ModelMessage[]): boolean =>
  messages.some((m) => Array.isArray(m.content) && (m.content as unknown as Array<Part & { toolName?: string }>).some((p) => p.type === 'tool-call' && isScreenTool(p.toolName)));
