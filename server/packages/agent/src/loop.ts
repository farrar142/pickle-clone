import type { CallPriority } from './ollama.js';
import { languageOf, type Locale } from '@pickle/protocol';
import { generateText, streamText, type ModelMessage, type ToolSet } from 'ai';
import { withNow } from './now.js';
import type { ModelRole, ModelRouter } from './router.js';
import { withModelPurpose } from './modelCall.js';
import { noThinking } from './thinking.js';
import { toolTalkGate, withoutToolTalk } from './toolTalk.js';

export interface AgentCall {
  id: string;
  name: string;
  input: unknown;
}

export interface AgentStep {
  /** 모델이 말한 글(도구를 부르기 전의 한마디일 수도 있다). */
  text: string;
  /** 부른 도구들. 없으면 이 차례의 최종 답이다. */
  calls: AgentCall[];
  /** 이 호출이 이력에 더하는 메시지(도구 호출 포함). 다음 호출에 이어 붙인다. */
  responseMessages: ModelMessage[];
  /** 출력 상한에 걸려 끊겼다. 이때 도구 입력(긴 `content` 등)은 잘려 있으니 실행하지 않는다. */
  truncated: boolean;
}

/**
 * 한 번의 모델 호출이 낼 수 있는 출력 토큰. 긴 문서는 `file_write` 의 입력으로 한 번에 나오므로
 * 문서 길이만큼 넉넉해야 한다(4,096 이면 긴 한국어 문서가 도구 입력 중간에서 잘렸다 — 리뷰 F1).
 */
export const AGENT_MAX_OUTPUT_TOKENS = 16_000;

export interface AgentStepInput {
  router: ModelRouter;
  system: string;
  messages: ModelMessage[];
  tools: ToolSet;
  maxOutputTokens?: number;
  abortSignal?: AbortSignal;
  /** 기본은 주 모델. */
  role?: ModelRole;
  /** 있으면 이 시각(한국 시간)을 이 호출의 맨 끝에 붙인다. */
  now?: Date;
  /** `now` 의 줄을 맨 끝이 아니라 마지막 사용자 말 뒤에 둔다(대화의 차례). */
  nowAfterSaid?: boolean;
  /** `now` 의 줄에 덧붙일 말(지금 켜 둔 것). 같은 줄이어야 내부 표시 거름에 함께 걸린다. */
  nowNote?: string;
  /** 사용자가 방금 쓴 말의 언어. 한국어가 아니면 `now` 의 줄에 그 언어로 답하라는 말을 덧붙인다(작은 모델은 안내 속의 한 줄을 놓친다). */
  said?: Locale;
  /** 사람이 기다리는 대화의 호출. 동시 처리 줄이 있는 공급자에서 작업보다 먼저 나간다. */
  urgent?: boolean;
  /** 줄의 단을 직접 정한다(`back`: 읽기·정리). 있으면 `urgent` 보다 앞선다. */
  priority?: CallPriority;
  /** 사람이 소리를 기다리는 호출(통화). 생각 없이 답한다. */
  quiet?: boolean;
}

/** 줄 세우기에 쓰는 호출의 급함. */
function pickleOptions(i: AgentStepInput): { providerOptions?: { pickle: Record<string, string | boolean> } } {
  const pickle: Record<string, string | boolean> | null = i.priority ? { priority: i.priority } : i.urgent ? { urgent: true } : null;
  return pickle ? { providerOptions: { pickle } } : {};
}

const SAID_NOTE = {
  en: 'Reply in English, including reminder text and titles.',
  ja: '返答・リマインダーの文・タイトルは日本語で書くこと。',
  'zh-Hant': '回覆、提醒文字和標題都用台灣繁體中文書寫。',
  tr: 'Yanıtı, hatırlatma metnini ve başlıkları Türkçe yaz.',
} as const;

function stepOptions(i: AgentStepInput) {
  const note = [i.nowNote, i.said && i.said !== 'ko' ? SAID_NOTE[i.said] : ''].filter(Boolean).join(' · ');
  const model = i.router.model(i.role ?? 'main');
  const pickle = pickleOptions(i).providerOptions;
  return {
    model,
    system: i.system,
    messages: i.now ? withNow(i.messages, i.now, i.nowAfterSaid, note) : i.messages,
    tools: i.tools,
    maxOutputTokens: i.maxOutputTokens ?? AGENT_MAX_OUTPUT_TOKENS,
    abortSignal: i.abortSignal,
    ...(pickle || i.quiet ? { providerOptions: { ...pickle, ...(i.quiet ? noThinking(model) : {}) } } : {}),
  };
}

/** 「<br>」·「<p></p>」 같은 태그와 「&nbsp;」. 「<https://…>」 같은 주소는 아니다. */
const MARKUP = /<\/?[a-z][a-z0-9]*(?:\s[^<>]*)?\/?>|&nbsp;/gi;
/** 「.」처럼, 태그를 빼고 글자·숫자·그림 문자가 하나도 없는 답은 빈 답이다. */
const says = (text: string): boolean => /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(text.replace(MARKUP, ''));

/** 사용자가 최근에 한 말: 도구 꼴의 글을 직접 물었는지 본다. */
const recentlySaid = (messages: ModelMessage[]): string =>
  messages
    .filter((m) => m.role === 'user')
    .slice(-3)
    .flatMap((m) => (typeof m.content === 'string' ? m.content : m.content.flatMap((p) => (p.type === 'text' ? p.text : []))))
    .join('\n');

const stepOf = (said: string, text: string, calls: ReadonlyArray<{ toolCallId: string; toolName: string; input: unknown }>, responseMessages: unknown, finishReason: string): AgentStep => ({
  text: says(withoutToolTalk(text, said)) ? withoutToolTalk(text, said).trim() : '',
  calls: calls.map((c) => ({ id: c.toolCallId, name: c.toolName, input: c.input })),
  responseMessages: responseMessages as ModelMessage[],
  truncated: finishReason === 'length',
});

/** 모델을 한 번 부른다. 도구는 실행하지 않고 호출만 돌려준다(루프는 부르는 쪽이 돈다). */
export async function runAgentStep(i: AgentStepInput): Promise<AgentStep> {
  const r = await generateText(stepOptions(i));
  return stepOf(recentlySaid(i.messages), r.text, r.toolCalls, r.response.messages, r.finishReason);
}

/** `runAgentStep` 의 흘려받는 꼴: 글 조각이 오는 대로 `onText` 에 넘긴다. */
export async function streamAgentStep(i: AgentStepInput, onText: (delta: string) => void, onToolInput?: (call: { id: string; name: string }, delta: string) => void): Promise<AgentStep> {
  // 오류는 흐름의 `error` 조각으로 받아 던진다. SDK 기본값은 콘솔에 찍는다.
  const r = streamText({ ...stepOptions(i), onError: () => {} });
  let text = '';
  const said = recentlySaid(i.messages);
  const gate = toolTalkGate(said, onText);
  const names = new Map<string, string>();
  for await (const part of r.stream) {
    if (part.type === 'tool-input-start') names.set(part.id, part.toolName);
    else if (part.type === 'tool-input-delta') onToolInput?.({ id: part.id, name: names.get(part.id) ?? '' }, part.delta);
    else if (part.type === 'text-delta') {
      text += part.text;
      gate.push(part.text);
    } else if (part.type === 'error') throw part.error;
    else if (part.type === 'abort') break;
  }
  i.abortSignal?.throwIfAborted();
  gate.end();
  return stepOf(said, text, await r.toolCalls, await r.responseMessages, await r.finishReason);
}

/** 도구 결과를 모델 메시지로 만든다. 이미지는 그대로 붙인다. */
export function toolResultMessage(calls: Array<{ call: AgentCall; ok: boolean; text: string; image?: { data: Uint8Array; mime: string }; files?: Array<{ data: Uint8Array; mime: string; name?: string }> }>): ModelMessage {
  return {
    role: 'tool',
    content: calls.map(({ call, ok, text, image, files = image ? [image] : [] }) => ({
      type: 'tool-result' as const,
      toolCallId: call.id,
      toolName: call.name,
      output: files.length > 0
        ? { type: 'content' as const, value: [{ type: 'text' as const, text }, ...files.map((f: { data: Uint8Array; mime: string; name?: string }) => ({ type: 'file' as const, data: { type: 'data' as const, data: Buffer.from(f.data).toString('base64') }, mediaType: f.mime, ...(f.name ? { filename: f.name } : {}) }))] }
        : ok
          ? { type: 'text' as const, value: text }
          : { type: 'error-text' as const, value: text },
    })),
  } as ModelMessage;
}

/** 출력 상한에 걸려 실행하지 않은 도구 호출에 모델이 받는 말. */
export const TRUNCATED_CALL_TEXT =
  '출력 길이 한도에 걸려 이 도구 입력이 잘렸다. 실행하지 않았다. 한 번의 응답에는 file_write 를 하나만 부르고, 한 번에 4,000자 안쪽으로 쓴다. 문서가 길면 처음 부분을 쓰고 같은 path 에 append: true 로 이어 쓴다. make_document 로 만들던 문서면 앞부분만 담아 만든 뒤 append_document 로 이어 붙인다.';

/** 제목 재료에는 도구 이름(`browser_open`)이 아니라 사람 말로 한 일을 준다 — 모델이 이름을 제목에 옮긴다(리뷰 F4′). */
const TOOL_DESCRIPTION: Readonly<Record<string, string>> = {
  browser_open: '웹 페이지 열기',
  browser_read: '웹 페이지 읽기',
  browser_click: '웹 페이지에서 누르기',
  browser_type: '웹 페이지에 입력하기',
  browser_screenshot: '웹 페이지 화면 보기',
  browser_upload: '웹 페이지에 파일 올리기',
  browser_download: '파일 내려받기',
  file_write: '문서 파일 쓰기',
  make_image: '그림 만들기',
  edit_image: '그림 고치기',
  list_images: '보관함의 그림 찾기',
  make_document: '문서 만들기',
  append_document: '문서 이어 쓰기',
  read_document: '문서 읽기',
  edit_document: '문서 고치기',
  find_drive_files: '드라이브 파일 찾기',
  read_drive_file: '드라이브 파일 읽기',
  upload_drive_file: '드라이브에 올리기',
  edit_drive_file: '드라이브 문서 고치기',
  ask_permission: '허락 받고 하기',
  request_login: '로그인 정보 여쭙기',
  request_access: '접근 켜기 여쭙기',
  request_card: '결제 수단 여쭙기',
  request_secret: '비밀 정보 여쭙기',
  request_code: '인증번호 여쭙기',
  request_takeover: '화면을 직접 해 달라고 여쭙기',
  vault_fill: '저장한 비밀 넣기',
};

const REQUEST_PREFIX = '이번 말: ';
const EARLIER_PREFIX = '이전 말: ';

/**
 * 제목을 지을 재료: 맡겨진 일의 최근 사용자 말과 모델이 하려는 도구 호출.
 * 사용자 마지막 말이 「hello」여도 모델이 문서를 다시 쓰려 하면 그 일이 제목이 되게 한다(리뷰 F4).
 */
export function titleSource(userTexts: string[], calls: Array<{ name: string; input: unknown }>): string {
  const recent = userTexts.slice(-3);
  const lines = recent.map((t, n) => `${n === recent.length - 1 ? REQUEST_PREFIX : EARLIER_PREFIX}${t.replace(/\s+/g, ' ').trim().slice(0, 300)}`);
  for (const c of calls) {
    const i = (c.input && typeof c.input === 'object' ? c.input : {}) as Record<string, unknown>;
    const what = typeof i.path === 'string' ? i.path : typeof i.url === 'string' ? i.url : typeof i.title === 'string' ? i.title : '';
    // 브라우저 단계를 「할 일」로 주면 첫 단계(「페이지 열기」)가 제목이 된다(#245): 주소만 자료로 준다.
    if (c.name.startsWith('browser_')) {
      if (what) lines.push(`여는 주소: ${what.slice(0, 200)}`);
      continue;
    }
    lines.push(`할 일: ${TOOL_DESCRIPTION[c.name] ?? '컴퓨터 작업'}${what ? ` ${what.slice(0, 200)}` : ''}`);
  }
  return lines.join('\n');
}

const TITLE_NOUN = '20자 이내 한국어 명사구';
const TITLE_EXAMPLES = '📅 2027년 공휴일 정리 / 🌤️ 서울 오늘 날씨 / 🍽️ 강남 점심 맛집 조사';
const LINK_EXAMPLE = '🌐 링크 페이지 정리';
/** 작은 모델은 안내보다 예의 언어를 따른다: 예도 그 말의 언어로 준다. */
const IN = {
  en: { noun: '40자 이내 영어 명사구(영어로만)', examples: '📅 2027 public holidays / 🌤️ Seoul weather today / 🍽️ Lunch spots in Gangnam', link: '🌐 Linked page summary' },
  ja: { noun: '20자 이내 일본어 명사구(일본어로만)', examples: '📅 2027年の祝日まとめ / 🌤️ ソウルの今日の天気 / 🍽️ 江南のランチ調査', link: '🌐 リンク先の整理' },
  'zh-Hant': { noun: '20자 이내 대만식 번체 중국어 명사구(번체 중국어로만)', examples: '📅 2027年國定假日整理 / 🌤️ 首爾今天的天氣 / 🍽️ 江南午餐調查', link: '🌐 連結頁面整理' },
  tr: { noun: '40자 이내 튀르키예어 명사구(튀르키예어로만)', examples: '📅 2027 resmî tatilleri / 🌤️ Seul’de bugün hava / 🍽️ Gangnam’da öğle yemeği', link: '🌐 Bağlantı sayfası özeti' },
};
/** 제목은 그 말의 언어로 짓는다. 안내가 한국어라 적어 주지 않으면 한국어로 나온다. */
const inLanguage = (system: string, said: string, screen?: Locale): string => {
  const lang = languageOf(said, screen);
  if (!lang || lang === 'ko') return system;
  return system.replace(TITLE_NOUN, IN[lang].noun).replace(TITLE_EXAMPLES, IN[lang].examples).replace(LINK_EXAMPLE, IN[lang].link);
};

/** 영어·일본어로 맡긴 일의 제목에, 맡긴 말에 없던 한글이 있으면 언어가 다른 제목이다. */
function wrongLanguage(title: string, said: string, source: string, screen?: Locale): boolean {
  const lang = languageOf(said, screen);
  return lang !== null && lang !== 'ko' && (title.match(/[가-힣]+/g) ?? []).some((word) => !source.includes(word));
}

const TITLE_SYSTEM = [
  '아래 대화와 할 일을 보고, 지금 맡은 일을 한 줄 제목으로 짓는다.',
  '상품·가게·사람 이름은 자료에 쓰인 그대로 옮기고 수식어를 덧붙이지 않는다(「쿠키 세트」는 「버터쿠키 세트」가 아니다).',
  '제목은 사용자가 이루려는 일(주문·조사·정리)을 말한다. 페이지 열기·장바구니 담기 같은 중간 단계는 제목으로 쓰지 않는다.',
  '「같은 가게」「거기」처럼 앞을 가리키는 말은 제목에 옮기지 않는다. 무엇인지 알면 그 이름을 쓰고 모르면 뺀다.',
  '제목에는 「이번 말」과 「할 일」에 있는 것만 넣는다. 「이전 말」은 이번 말이 「그거」「응」처럼 앞을 가리킬 때 뜻을 찾는 데만 쓰고, 거기에만 있는 물건·일은 넣지 않는다.',
  `맨 앞에 일에 어울리는 이모지 하나, 띄우고 ${TITLE_NOUN}.`,
  '제목은 할 일만 말한다. 진행·대기·완료·취소 같은 상태는 담지 않는다.',
  `예: ${TITLE_EXAMPLES}`,
  `도구·함수 이름(browser_open 같은 영문 식별자)은 쓰지 않고, 사용자가 쓴 낱말로 짓는다. 예: ${LINK_EXAMPLE}`,
  '제목만 쓴다. 따옴표·마침표·설명·머리말은 쓰지 않는다.',
].join('\n');

/** 제목 모델 한 번의 결과 요약. 빈 제목이 나오면 이유를 로그에 남기려고 쓴다. */
export interface TitleAttempt {
  finishReason: string;
  /** 모델이 낸 글(앞 80자). */
  text: string;
}

/** 제목 재료를 모델에 넘기는 말. 사용자 말을 대화로 이어 붙이면 긴 지시문을 제목 대신 「수행」하려 든다 — 인용한 자료로 감싼다. */
function titleRequest(source: string): string {
  return `<일>\n${source}\n</일>\n위 일의 제목 한 줄만 써라. 일 자체를 하지 않는다.`;
}

/**
 * 재료의 낱말 앞에 모델이 덧붙인 수식어를 뗀다(「쿠키」를 「버터쿠키」로 — #252). 제목 낱말이 재료에 없고 그 뒷부분(두 글자 이상)이
 * 재료의 낱말 머리에 있으면 뒷부분만 남긴다. 요약하며 새로 쓴 낱말(「맛집」)은 건드리지 않는다.
 */
function groundTitle(title: string, source: string): string {
  return title.replace(/[가-힣]{4,}/g, (word) => {
    if (source.includes(word)) return word;
    for (let cut = 2; cut <= word.length - 2; cut += 1) {
      const tail = word.slice(cut);
      if (!source.includes(word.slice(0, cut)) && new RegExp(`(?<![가-힣])${tail}`).test(source)) return tail;
    }
    return word;
  });
}

/** 둘째 시도: 긴 사용자 말을 앞 80자로 줄여, 지시문이 길어 제목 요청이 묻히는 경우를 피한다. */
function shortenSource(source: string): string {
  return source
    .split('\n')
    .map((l) => ([REQUEST_PREFIX, EARLIER_PREFIX].some((p) => l.startsWith(p)) ? l.slice(0, REQUEST_PREFIX.length + 80) : l))
    .join('\n');
}

/**
 * 작업 카드 제목(이모지+제목)을 가벼운 모델로 뽑는다. 다듬은 뒤 비면 줄인 재료로 한 번 더 묻는다.
 * 그래도 비면 빈 문자열 — 부르는 쪽이 대체 제목을 쓴다. 던지면 부르는 쪽이 기록하고 같은 대체값을 쓴다.
 * 출력 상한은 넉넉히 둔다: 60 토큰일 때 긴 요청에서 글이 비어 나왔다(리뷰 F15). 생각은 끈다(제목에 필요 없다).
 */
export async function suggestTaskTitle(router: ModelRouter, source: string, abortSignal?: AbortSignal, onEmpty?: (attempts: TitleAttempt[]) => void, screen?: Locale): Promise<string> {
  const attempts: TitleAttempt[] = [];
  const said = source.split('\n').findLast((l) => l.startsWith(REQUEST_PREFIX))?.slice(REQUEST_PREFIX.length) ?? '';
  for (const src of [source, shortenSource(source)]) {
    const r = await withModelPurpose('title', () => generateText({
      model: router.model('light'),
      system: inLanguage(TITLE_SYSTEM, said, screen),
      messages: [{ role: 'user', content: titleRequest(src) }],
      maxOutputTokens: 200,
      providerOptions: { anthropic: { thinking: { type: 'disabled' } } },
      abortSignal,
    }));
    const title = groundTitle(cleanTitle(r.text), source);
    if (title && !wrongLanguage(title, said, source, screen)) return title;
    attempts.push({ finishReason: String(r.finishReason), text: r.text.slice(0, 80) });
  }
  onEmpty?.(attempts);
  return '';
}

/** 맡긴 뒤에 생긴 일. 일어난 순서대로 넘긴다. */
export type RetitleEvent =
  | { kind: 'asked'; title: string; rows: Array<{ label: string; value: string }> }
  | { kind: 'said'; text: string }
  | { kind: 'done'; answer: string };

export function retitleSource(current: string, events: RetitleEvent[]): string {
  const one = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 300);
  const lines = events.map((e) => {
    if (e.kind === 'said') return `사용자 말: ${one(e.text)}`;
    if (e.kind === 'done') return `마친 뒤 보고: ${one(e.answer)}`;
    return `허락 카드: ${one(e.title)} (${e.rows.map((r) => `${r.label} ${r.value}`).join(', ')})`;
  });
  return [`지금 제목: ${current}`, ...lines].join('\n');
}

const RETITLE_SYSTEM = [
  '맡은 일의 지금 제목과 그 뒤에 생긴 일을 보고, 지금 맞는 제목을 한 줄로 짓는다.',
  '허락 카드는 그때 하려던 내용이다. 그 뒤의 사용자 말이 내용(상품·수량·받는 사람·시각)을 바꾸거나 더하면 바뀐 전체를 말한다. 그대로 남는 것은 빼지 않는다.',
  '「마친 뒤 보고」가 있으면 실제로 한 일에 맞춘다. 빠지거나 바뀐 것은 제목에 남기지 않는다. 보고가 되묻기만 하면 제목은 사용자가 마지막에 부탁한 일이다.',
  '내용이 바뀌지 않았으면(조건을 달았을 뿐이어도) 지금 제목을 그대로 쓴다.',
  `맨 앞에 일에 어울리는 이모지 하나, 띄우고 ${TITLE_NOUN}.`,
  '제목은 할 일만 말한다. 진행·대기·완료·취소 같은 상태는 담지 않는다.',
  '제목만 쓴다. 따옴표·마침표·설명·머리말은 쓰지 않는다.',
].join('\n');

/** 내용이 바뀐 작업의 제목을 가벼운 모델로 다시 짓는다. 비면 빈 문자열 — 부르는 쪽이 옛 제목을 둔다. */
export async function suggestRetitle(router: ModelRouter, source: string, abortSignal?: AbortSignal, screen?: Locale): Promise<string> {
  const r = await withModelPurpose('title', () => generateText({
    model: router.model('light'),
    system: inLanguage(RETITLE_SYSTEM, source.split('\n', 1)[0]!.replace('지금 제목: ', ''), screen),
    messages: [{ role: 'user', content: `<일>\n${source}\n</일>\n위 일의 지금 제목 한 줄만 써라. 일 자체를 하지 않는다.` }],
    maxOutputTokens: 200,
    providerOptions: { anthropic: { thinking: { type: 'disabled' } } },
    abortSignal,
  }));
  return cleanTitle(r.text);
}

/** 제목 끝에 붙은 상태 말(「진행 중」「대기」「완료」「취소됨」). 「주문 취소」처럼 할 일인 말은 두고, 상태로만 쓰이는 꼴만 뗀다. */
const STATE_TAIL = /(?:\s*[·(（-]\s*|\s+)(?:(?:진행|대기|완료)(?:\s*중)?|(?:진행|대기|완료|취소|중단|보류)(?:됨|됐음))[)）]?$/;

const dropStateTail = (title: string): string => (STATE_TAIL.test(title) ? dropStateTail(title.replace(STATE_TAIL, '')) : title);

/** 제목만 보면 무엇인지 모르는 가리키는 말(「같은 가게」「거기서」). */
const POINTER = /(?<![\p{L}])(?:(?:같은|그|저)\s*(?:가게|곳|사이트)(?:에서|의)?|(?:거기|여기)(?:서|에서)?)(?![\p{L}])\s*/gu;
/** 제목 끝에 붙은 첫 단계 말. */
const STEP_TAIL = /\s*(?:웹\s*)?페이지\s*열기$/;

/**
 * 허락 카드의 제목으로 작업 제목을 만든다(#245). 카드 제목은 하려는 일을 가장 정확히 말한다.
 * 명사구로 못 바꾸는 문장이거나 중간 단계(장바구니 담기)를 묻는 카드면 빈 문자열 — 부르는 쪽이 옛 제목을 둔다.
 */
export function cardTitle(emoji: string, title: string): string {
  const phrase = title
    .trim()
    .replace(/[?？!.\s]+$/, '')
    .replace(/\s*([가-힣]+)할까요$/, ' $1')
    .replace(/\s*하기$/, '')
    .replace(/(?:을|를)\s+(?=(?:주문|신청|전송|삭제|결제|가입|예약)$)/, ' ');
  if (/장바구니|(?:까요|나요|세요|어요|아요|해요|니다|니까|할까)$/.test(phrase)) return '';
  const cleaned = cleanTitle(phrase);
  return cleaned ? `${emoji} ${cleaned}` : '';
}

const TITLE_CHARS = 40;

/** 넘치면 낱말 사이에서 자르고 말줄임표를 붙인다. 낱말 하나가 길면 글자 사이에서 자른다. */
export function shorten(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  const head = chars.slice(0, max - 1).join('');
  const word = chars[max - 1] === ' ' ? head : head.slice(0, head.lastIndexOf(' ') + 1);
  return `${(word.trim().length >= max / 2 ? word : head).trimEnd()}…`;
}

/**
 * 모델이 준 제목을 한 줄로 다듬는다. 첫 줄이 「제목:」·빈 줄·마크다운 머리뿐이어도 다음 줄에서 찾는다
 * (첫 줄만 보면 빈 값이 되어 사용자 말을 자른 대체값이 카드에 남았다 — 리뷰 F4″).
 */
export function cleanTitle(raw: string): string {
  for (const line of raw.split('\n')) {
    const cleaned = line
      .replace(/^\s*#+\s*/, '')
      .replace(/\*\*/g, '')
      .replace(/^\s*(?:작업\s*)?(?:카드\s*)?제목\s*[:：]\s*/, '')
      .replace(/\b[a-z]+(?:_[a-z0-9]+)+\b\s*/g, '')
      // 제목은 글자 그대로 보인다: 백틱은 뺀다(자르다 짝이 깨지지도 않는다).
      .replace(/`/g, '')
      .replace(/^["'“”‘’「」\s]+|["'“”‘’「」.\s]+$/g, '');
    const t = shorten(dropStateTail(cleaned.replace(POINTER, '').replace(STEP_TAIL, '')).trim(), TITLE_CHARS);
    if (/[\p{L}\p{N}]/u.test(t)) return t;
  }
  return '';
}

/**
 * 모델 없이 쓰는 제목: 하려던 일로 정해 둔 「이모지 + 제목」. 사용자 말을 잘라 쓰지 않는다(리뷰 F4″).
 */
export function fallbackTitle(calls: Array<{ name: string; input: unknown }>): string {
  const first = calls[0];
  const url = first && first.input && typeof first.input === 'object' ? (first.input as { url?: unknown }).url : undefined;
  if (first?.name === 'file_write') return '📄 문서 정리';
  if (typeof url === 'string' && /^https?:\/\/search\.naver\.com\//.test(url)) return '🔎 웹 조사';
  if (first?.name.startsWith('browser_')) return '🌐 링크 페이지 정리';
  return '📄 문서 정리';
}

const EMOJI_RE = /^\p{Extended_Pictographic}\uFE0F?/u;
const TRAILING_PARTICLE = /(?:에서|부터|까지|으로|에게|이랑|하고|과|와|을|를|은|는|이|가|의|에|로|도)$/;

/**
 * 제목 모델이 끝내 빈 글을 낼 때 쓰는 제목: 하려던 일의 이모지 + 사용자 첫 문장의 앞 낱말들(낱말을 자르지 않고 18자 안쪽, 뺀 낱말이 있으면 말줄임표).
 * 사용자 말이 없거나 낱말이 안 나오면 정해 둔 대체 제목(`fallbackTitle`)이다(리뷰 F15).
 */
export function keywordTitle(userText: string, calls: Array<{ name: string; input: unknown }>): string {
  const base = fallbackTitle(calls);
  const emoji = EMOJI_RE.exec(base)?.[0] ?? '📄';
  const sentence = userText.replace(/\s+/g, ' ').trim().split(/(?<=[.!?。])\s/)[0] ?? '';
  const words: string[] = [];
  let len = 0;
  let cut = false;
  for (const raw of sentence.split(' ')) {
    const w = raw.replace(/[「」"'“”‘’`,，.。]/g, '');
    if (!w) continue;
    const next = len + w.length + (words.length ? 1 : 0);
    if (next > 18) {
      cut = true;
      break;
    }
    words.push(w);
    len = next;
  }
  const last = words.at(-1);
  if (last) words[words.length - 1] = last.replace(TRAILING_PARTICLE, '') || last;
  // 띄어 쓰지 않는 말(일본어)은 낱말로 나뉘지 않아 글자에서 자른다.
  const phrase = words.join(' ') || (/^[^ ]*[\u3041-\u30ff\u4e00-\u9fff]/.test(sentence) ? [...sentence].slice(0, 17).join('') : '');
  return /[\p{L}\p{N}]/u.test(phrase) ? `${emoji} ${phrase}${cut ? '…' : ''}` : base;
}
