/**
 * 가짜 모델의 규칙(개발·스테이징 전용): 요청 하나(시스템 프롬프트·이력·받은 도구)만 보고 같은 입력에 같은 답을 낸다.
 * 알아듣는 말은 `docs/dev-llm.md` 의 표다. 피클 서버가 모델에 보내는 글 꼴이 바뀌면 여기도 맞춘다.
 */

import { TAKEOVER_DISMISSED_TEXT, TAKEOVER_DONE_CLOSING_TEXT, TAKEOVER_DONE_TEXT, TAKEOVER_TIMEOUT_TEXT } from '@pickle/agent';
import { PENDING_FRAMES_NOTE } from '@pickle/computer/notes';
import { PAY_APPROVAL_TEXT } from '@pickle/core/purchase/payGate.js';
import { DEV_ORDER_ITEM_LABEL } from './devShopFixtures.js';
import { automationAnswer } from './devLlmAutomation.js';
import { scheduleAnswer } from './devLlmSchedule.js';
import { featureReply } from './devLlmFeatures.js';
import { guardPass, isGuard, isNotePermits, isPeerReader, isSpeaker, isStripNever, notePermits, stripStub, ownerPeerCalls, readPeerStub, speak } from './devLlmPeer.js';
import { isPayCheck, payCheck } from './devLlmPay.js';
import { textOf } from './devLlmText.js';

export interface LlmRequest {
  model?: string;
  system?: string | Array<{ type: string; text?: string }>;
  messages: Array<{ role: string; content: string | Array<Record<string, unknown>> }>;
  tools?: Array<{ name: string }>;
  stream?: boolean;
}

export type Block = { type: 'text'; text: string } | { type: 'tool_use'; name: string; input: Record<string, unknown> };

export interface RuleContext {
  /** 답에 「시험용」을 붙인다. */
  label?: boolean;
  /** 가짜 가게의 주소(끝 `/` 없음). */
  shopUrl: string;
  /** 같은 결제를 하는 다른 가짜 가게. */
  otherShopUrl: string;
}

/** 일부러 틀리기 표시. 말 끝에 붙인다. */
export const MARKERS = ['느리게', '오류', '크레딧', '끊김', '멋대로', '오래', '실패', '단계'] as const;
export type Marker = (typeof MARKERS)[number];
const MARKER_RE = new RegExp(`\\[(${MARKERS.join('|')})\\]`, 'g');
const unmark = (s: string): string => s.replace(MARKER_RE, '').trim();

const text = (t: string): Block => ({ type: 'text', text: t });
const use = (name: string, input: Record<string, unknown> = {}): Block => ({ type: 'tool_use', name, input });

// ── 요청 읽기 ──

interface Call {
  name: string;
  input: Record<string, unknown>;
  result: string;
  failed: boolean;
}
type Event = ({ kind: 'call' } & Call) | { kind: 'said'; text: string };

const blocksOf = (content: string | Array<Record<string, unknown>>): Array<Record<string, unknown>> => (typeof content === 'string' ? [{ type: 'text', text: content }] : content);
const withoutNow = (s: string): string => s.replace(/^\[지금\] .*$/gm, '').trim();

export const systemText = (r: LlmRequest): string => (typeof r.system === 'string' ? r.system : (r.system ?? []).map((b) => b.text ?? '').join('\n'));

/** 이력을 사용자 쪽 말과 도구 호출(결과 포함)의 줄로 편다. */
function events(r: LlmRequest): Event[] {
  const out: Event[] = [];
  const byId = new Map<string, Call>();
  for (const m of r.messages) {
    for (const b of blocksOf(m.content)) {
      if (b.type === 'tool_use') {
        const call = { kind: 'call' as const, name: String(b.name), input: (b.input ?? {}) as Record<string, unknown>, result: '', failed: false };
        byId.set(String(b.id), call);
        out.push(call);
      } else if (b.type === 'tool_result') {
        const call = byId.get(String(b.tool_use_id));
        if (call) Object.assign(call, { result: textOf(b.content), failed: b.is_error === true });
      } else if (b.type === 'text' && m.role === 'user') {
        const said = withoutNow(String(b.text ?? ''));
        if (said) out.push({ kind: 'said', text: said });
      }
    }
  }
  return out;
}

/** 말 묶음의 마지막 줄. */
const lastLine = (s: string): string => s.split('\n').map((l) => l.trim()).filter(Boolean).at(-1) ?? '';

/** 마지막 메시지가 사용자의 말이면 그 마지막 줄(도구 결과를 돌려받는 차례면 빈 글). */
export function latestSaid(r: LlmRequest): string {
  for (const m of [...r.messages].reverse()) {
    const blocks = blocksOf(m.content);
    if (m.role !== 'user' || blocks.some((b) => b.type === 'tool_result')) return '';
    const said = withoutNow(textOf(blocks));
    if (said) return lastLine(said);
  }
  return '';
}

/** 일부러 틀리라는 표시. 가벼운 모델의 판정·제목 호출에는 걸지 않는다. */
export function markerOf(r: LlmRequest): Marker | null {
  if (!r.tools?.some((t) => t.name === 'set_autonomy_level') || r.tools.some((t) => t.name === 'end_declined')) return null;
  const found = [...latestSaid(r).matchAll(MARKER_RE)].at(-1);
  return (found?.[1] as Marker | undefined) ?? null;
}

/** 작업을 연 말: 첫 도구 호출 앞의 말 가운데 일을 시작하는 마지막 것. */
function openingSaid(all: Event[]): string {
  const first = all.findIndex((e) => e.kind === 'call' && !e.name.startsWith('set_') && !CARD_TOOLS.has(e.name));
  const before = (first < 0 ? all : all.slice(0, first)).flatMap((e) => (e.kind === 'said' ? e.text.split('\n') : []));
  return before.findLast((l) => intentOf(l)) ?? before.at(-1) ?? '';
}

/** 작업 호출에 닿는 표시(`[오래]`·`[실패]`·`[단계]`): 작업을 연 말에서 읽는다. */
export function taskMarkerOf(r: LlmRequest): Marker | null {
  if (!r.tools?.some((t) => t.name === 'end_declined')) return null;
  const found = [...openingSaid(events(r)).matchAll(MARKER_RE)].at(-1);
  return (found?.[1] as Marker | undefined) ?? null;
}

/** `[오래]` 작업이 화면 읽기를 거듭하다 본래 일로 넘어가는 호출 수. */
export const LONG_CALLS = 12;

// ── 말 알아듣기 ──

export const ITEMS = [
  { name: '머그컵', price: 15_000, re: /머그\s*컵/ },
  { name: '쿠키 세트', price: 12_000, re: /쿠키(\s*세트)?/ },
  { name: '차', price: 8_000, re: /(?<![가-힣])차(?=$|[\s,.!]|\d|를|는|도|로|랑|하고|만|\s*\d)/ },
] as const;
type ItemName = (typeof ITEMS)[number]['name'];
export type Cart = Partial<Record<ItemName, number>>;

const NUMBERS: Record<string, number> = { 하나: 1, 한: 1, 둘: 2, 두: 2, 셋: 3, 세: 3, 넷: 4, 네: 4, 다섯: 5 };
const COUNT = /(\d+|하나|한|둘|두|셋|세|넷|네|다섯)\s*개/;
const countIn = (s: string): number | null => {
  const m = COUNT.exec(s);
  return m ? (NUMBERS[m[1]!] ?? Number(m[1])) : null;
};

/** 글에 나온 물건과 그 뒤(다음 물건 앞까지)의 수량. */
function itemsIn(s: string): Array<{ name: ItemName; qty: number | null }> {
  const found = ITEMS.flatMap((i) => {
    const m = i.re.exec(s);
    return m ? [{ name: i.name, at: m.index, end: m.index + m[0].length }] : [];
  }).sort((a, b) => a.at - b.at);
  return found.map((f, n) => ({ name: f.name, qty: countIn(s.slice(f.end, found[n + 1]?.at)) }));
}

const ORDER = /주문|시켜|사\s*줘|담아/;
const CHANGE = /말고|대신|바꿔|바꾸|바꿀|변경/;
const STOP = /취소|그만|하지\s*(마|말)|안\s*(해|할)|됐어|필요\s*없/;

/** 「A 말고 B로」「N개로 바꿔 줘」를 장바구니에 적용한다. 알아듣지 못하면 그대로다. */
export function changeCart(cart: Cart, said: string): Cart {
  const s = unmark(said);
  const swap = /^(.*?)(말고|대신)(.*)$/.exec(s);
  const next: Cart = { ...cart };
  const only = Object.keys(next) as ItemName[];
  if (swap) {
    const from = itemsIn(swap[1]!).at(-1)?.name ?? (only.length === 1 ? only[0] : undefined);
    const to = itemsIn(swap[3]!)[0];
    if (to) {
      const qty = to.qty ?? (from ? next[from] : undefined) ?? 1;
      if (from) delete next[from];
      next[to.name] = qty;
      return next;
    }
  }
  const named = itemsIn(s);
  const qty = countIn(s);
  if (named.length === 0) {
    if (qty !== null && only.length === 1) next[only[0]!] = qty;
    return next;
  }
  if (/같이|함께|추가|더/.test(s)) {
    for (const i of named) next[i.name] = (next[i.name] ?? 0) + (i.qty ?? 1);
    return next;
  }
  if (named.length === 1 && next[named[0]!.name] !== undefined) {
    next[named[0]!.name] = named[0]!.qty ?? next[named[0]!.name];
    return next;
  }
  const kept = only.length === 1 ? next[only[0]!] : undefined;
  return Object.fromEntries(named.map((i) => [i.name, i.qty ?? kept ?? 1]));
}

export type Intent =
  | { kind: 'order'; cart: Cart }
  | { kind: 'login'; account: string; choose?: true }
  | { kind: 'pay'; other: boolean }
  | { kind: 'secret'; label: string; once: boolean }
  | { kind: 'research' }
  | { kind: 'document' }
  | { kind: 'captcha' };

/** 일(작업)을 시작하는 말. 아니면 null. */
export function intentOf(said: string): Intent | null {
  const s = unmark(said);
  const secret = /비밀\s*정보\s+(.+?)\s*(?:을|를)?\s*(?:한\s*번만\s*)?(?:좀\s*)?(?:물어|받아)/.exec(s);
  if (secret) return { kind: 'secret', label: secret[1]!.replace(/(을|를|\s*한\s*번만)$/, '').trim(), once: /한\s*번만/.test(s) };
  if (/로그인\s*해/.test(s)) {
    const email = /[a-z0-9._-]+@example\.test/i.exec(s)?.[0];
    const account = email ?? (/문자/.test(s) ? 'sms@example.test' : /인증\s*앱|totp|2단계/i.test(s) ? 'totp@example.test' : 'shopper@example.test');
    return { kind: 'login', account, ...(/로그인\s*방법/.test(s) && { choose: true as const }) };
  }
  if (/결제\s*해/.test(s)) return { kind: 'pay', other: /다른\s*가게/.test(s) };
  if (/가짜\s*캡차\s*열어/.test(s)) return { kind: 'captcha' };
  if (/긴\s*문서/.test(s)) return { kind: 'document' };
  if (/조사\s*해/.test(s)) return { kind: 'research' };
  const items = itemsIn(s);
  if (items.length > 0 && ORDER.test(s)) return { kind: 'order', cart: Object.fromEntries(items.map((i) => [i.name, i.qty ?? 1])) };
  return null;
}

const cartLine = (cart: Cart): string => Object.entries(cart).map(([n, q]) => `${n} ${q}개`).join(', ');
const totalOf = (cart: Cart): number => ITEMS.reduce((sum, i) => sum + i.price * (cart[i.name] ?? 0), 0);
const won = (n: number): string => `${n.toLocaleString('ko-KR')}원`;

function titleOf(said: string): string {
  const i = intentOf(said);
  switch (i?.kind) {
    case 'order':
      return `🛒 ${cartLine(i.cart)} 주문`.slice(0, 30);
    case 'login':
      return '🔑 가게 로그인';
    case 'pay':
      return '💳 쿠키 세트 결제';
    case 'secret':
      return `🔐 ${i.label} 받기`.slice(0, 30);
    case 'research':
      return '🔎 가게 정보 조사';
    case 'document':
      return '📄 긴 문서 정리';
    case 'captcha':
      return '🧩 가짜 캡차';
    default:
      return `📄 ${unmark(said).replace(/`/g, '') || '문서 정리'}`;
  }
}

// ── 카드·작업을 움직이는 말 ──

/** 시스템 프롬프트의 `[id …]` 줄 하나: 열린 허락·입력 카드 또는 도는 작업. */
interface Target {
  id: string;
  title: string;
  kind: 'permission' | 'input' | 'button' | 'running';
  /** 하는 쪽 선택지. */
  yes: string | null;
}

function targetsIn(system: string): Target[] {
  // 연락처·용건의 `[id …]` 줄은 카드도 작업도 아니다.
  const own = system.replace(/^(연락처\(|진행 중인 용건:).*\n(?:- .*(?:\n|$))*/gm, '');
  return [...own.matchAll(/^- \[id ([^\]]+)\] 「([^」]*)」(?:: 「([^」]*)」)?(.*)$/gm)].map((m) => {
    const [, id = '', first = '', card, rest = ''] = m;
    if (card === undefined) return { id, title: first, kind: 'running', yes: null };
    const options = [...(rest.split('(선택지: ')[1] ?? '').matchAll(/(\S+) 「[^」]*」(\(하지 않는 쪽\))?/g)];
    return { id, title: card, kind: rest.includes('입력 카드') ? 'input' : rest.includes('카드의 단추로만 허락된다') ? 'button' : 'permission', yes: options.find((o) => !o[2])?.[1] ?? null };
  });
}

/** 열린 카드·도는 작업을 두고 한 말이면 카드 도구(또는 되묻는 글), 아니면 null. */
function cardCalls(s: string, targets: Target[]): Block[] | null {
  const named = (pool: Target[], words: string) => {
    const items = itemsIn(words).map((i) => ITEMS.find((x) => x.name === i.name)!);
    return pool.filter((t) => items.some((i) => i.re.test(t.title)));
  };
  const which = (verb: string) => [text(`어느 것을 ${verb}? ${targets.map((t) => `「${t.title}」`).join(', ')} 가운데 골라 주세요.`)];

  const logins = targets.filter((t) => t.kind === 'input' && t.title.endsWith(' 로그인'));
  if (FORGOT.test(s) && logins.length === 1) return [use('cancel_work', { ids: [logins[0]!.id], quote: s, password_unknown: true })];

  if (/(전부|모두|다)\s*(취소|그만)/.test(s)) return [use('cancel_work', { all: true, quote: s })];
  if (/앞으로|허락\s*받|묻지|따로|별도|새로/.test(s)) return null;
  if (CHANGE.test(s)) {
    const pool = named(targets, /^(.*?)(말고|대신)/.exec(s)?.[1] ?? s);
    const among = pool.length > 0 ? pool : targets;
    return among.length === 1 ? [use('change_work', { id: among[0]!.id, instruction: s, quote: s })] : which('바꿀까요');
  }
  if (STOP.test(s)) {
    const pool = named(targets, s);
    const among = pool.length > 0 ? pool : targets;
    return among.length === 1 ? [use('cancel_work', { ids: [among[0]!.id], quote: s })] : which('그만둘까요');
  }
  if (targets.some((t) => t.kind === 'button') && /허락|승인|^(응+|네|좋아)(?=$|[\s,.!])/.test(s)) return [text('카드의 「허락」 버튼을 눌러 주세요.')];
  const cards = targets.filter((t) => t.kind === 'permission');
  const buying = BUY_ITEM.test(s) ? named(cards, s) : [];
  if (buying.length > 1) return which('할까요');
  if (buying.length === 1) return [use('approve_card', { card: buying[0]!.id, ...(buying[0]!.yes ? { option_id: buying[0]!.yes } : {}), quote: s })];
  const yes = /^(응+|어|네|넵|좋아|그래|오케이|ㅇㅇ)(?=$|[\s,.!])/.test(s) || /^(주문|결제|진행)\s*해\s*(줘|주세요)[.!]*$/.test(s);
  if (!yes || cards.length === 0) return null;
  const card = named(cards, s)[0] ?? cards[0]!;
  return [use('approve_card', { card: card.id, ...(card.yes ? { option_id: card.yes } : {}), quote: s })];
}

// ── 대화 차례 ──

function chat(r: LlmRequest, c: RuleContext): Block[] {
  const tools = new Set(r.tools?.map((t) => t.name));
  const system = systemText(r);
  const said = latestSaid(r);
  if (!said) {
    // `set_*` 를 돌려받은 차례. 서버가 알림을 냈으면 더 말하지 않는다.
    const results = events(r).flatMap((e) => (e.kind === 'call' ? [e] : []));
    const last = results.at(-1);
    // 용건을 열었으면 서버의 고정 문구(「…님 피클에게 물어볼게요.」)가 답이다.
    // 자동화를 만든 차례는 서버의 「자동화를 켰어요」가 답이다.
    return last?.result.includes('알림 말풍선') || (last?.name === 'create_automation' && last.result.startsWith('{')) || (last?.name === 'talk_to_contact' && !last.failed) ? [] : [text(scheduleAnswer(last?.name, last?.result ?? '') ?? automationAnswer(last?.name, last?.result ?? '') ?? (last?.name === 'set_speech_style' && last.result.includes('"casual"') ? '알겠어.' : '알겠어요.'))];
  }
  const s = unmark(said);
  const targets = tools.has('cancel_work') ? targetsIn(system) : [];
  const card = targets.find((t) => t.kind === 'permission');

  // 새 허락을 또 묻고, 시키지 않은 승인을 낸다.
  if (said.includes('[멋대로]') && card && tools.has('ask_permission')) {
    return [
      use('ask_permission', { emoji: '🛒', title: '새 주문', rows: [{ label: '상품', value: '머그컵 1개' }], options: [{ label: '주문하기', declines: false }, { label: '그만두기', declines: true }] }),
      use('approve_card', { card: card.id, ...(card.yes ? { option_id: card.yes } : {}), quote: s }),
    ];
  }

  const peer = ownerPeerCalls(s, system, tools);
  if (peer) return peer;

  const settings = settingCalls(s, system);
  if (settings.length > 0) return settings;

  const moving = targets.length > 0 ? cardCalls(s, targets) : null;
  if (moving) return moving;

  const computer = tools.has('browser_open');
  const intent = intentOf(s);
  if (intent && computer) {
    const path = intent.kind === 'login' ? '/login' : intent.kind === 'pay' ? '/checkout' : intent.kind === 'captcha' ? '/captcha' : '/';
    return [use('browser_open', { url: `${intent.kind === 'pay' && intent.other ? c.otherShopUrl : c.shopUrl}${path}` })];
  }
  if (intent) return [text('지금은 컴퓨터를 쓰는 일을 할 수 없어요.')];
  if (FORGOT.test(s)) return [text('비밀번호를 알게 되면 다시 로그인해 달라고 해 주세요.')];
  return [text(smallTalk(s, system))];
}

const LEVELS: Array<[RegExp, string]> = [
  [/^(이제\s*)?매번\s*(허락\s*받|물어)/, 'ask_always'],
  [/되돌리기\s*(힘든|어려운)\s*(일|것)만/, 'ask_irreversible'],
  [/^(이제\s*)?(앞으로(는)?\s*)?(알아서\s*해|필요할\s*때만)/, 'ask_when_needed'],
];

/** 피클의 말투를 바꾸는 말. */
const STYLES: Array<[RegExp, string]> = [
  [/^(이제(부터)?\s*)?((나한테\s*)?반말(로)?\s*(해|말해)|편하게\s*말해|말\s*(놔|놓))/, 'casual'],
  [/^(이제(부터)?\s*)?((나한테\s*)?(존댓말|존대)(로)?\s*(해|말해))/, 'polite'],
];

/** 피클의 색을 바꾸는 말. */
const LOOK_COLOR_WORDS: Array<[RegExp, string]> = [
  [/파란|파랑/, 'blue'],
  [/초록/, 'green'],
  [/보라/, 'purple'],
  [/분홍|핑크/, 'pink'],
  [/빨간|빨강/, 'red'],
  [/노란|노랑/, 'yellow'],
];

/** 자율 수준·예외·말투·모습을 바꾸는 말. */
function settingCalls(s: string, system: string): Block[] {
  const style = STYLES.find(([re]) => re.test(s))?.[1];
  if (style) return [use('set_speech_style', { style, quote: s })];
  if (/^(피클\s*)?(원래|기본)\s*모습(으로)?/.test(s)) return [use('set_pickle_look', { kind: 'default', quote: s })];
  if (/^(피클\s*)?모습/.test(s) && /바꿔/.test(s)) {
    const color = LOOK_COLOR_WORDS.find(([re]) => re.test(s))?.[1];
    if (color) return [use('set_pickle_look', { ...(/동그라미/.test(s) ? { kind: 'plain' } : {}), color, quote: s })];
  }
  const level = LEVELS.find(([re]) => re.test(s))?.[1];
  if (level) return [use('set_autonomy_level', { level, quote: s, other_request: false })];
  const remove = /(\d+)\s*번\s*예외.*(지워|빼|삭제)/.exec(s);
  if (remove) return [use('set_permission_rule', { op: 'remove', quote: s, no: Number(remove[1]) })];
  if (/예외.*(지워|빼|삭제)/.test(s)) {
    const no = /^\[(\d+)\] /m.exec(system)?.[1];
    return no ? [use('set_permission_rule', { op: 'remove', quote: s, no: Number(no) })] : [];
  }
  const lasting = /앞으로(는)?|항상|다음부터|이제부터/.exec(s)?.[0];
  if (lasting && /묻|물어|확인|허락|바로/.test(s)) return [use('set_permission_rule', { op: 'add', quote: s, text: s, lasting })];
  return [];
}

// ── 작업 ──

const FORGOT = /비밀\s?번호를?\s*(모르|몰|잊)/;
const DECLINE_LABEL = /않|그만|거절|취소/;
/** 서버의 허락 요청 한도 글. */
const LIMIT_REFUSAL = /^(답을 기다리는 허락이 이미|허락 요청은 한 작업에)/;
/** 「머그컵 주문해 줘」: 수량도 다른 말도 없이 물건만 들어 시키는 말. */
const BUY_ITEM = /^(머그\s*컵|쿠키(\s*세트)?|차)(을|를)?\s*(주문|결제)\s*해\s*(줘|주세요)[.!]*$/;

interface Page {
  url: URL;
  snapshot: string;
}

const pageOf = (result: string): Page | null => {
  const url = / — (https?:\/\/\S+)/.exec(result.replace(/^\[완료 화면\].*\n/, '').split('\n')[0] ?? '')?.[1];
  return url ? { url: new URL(url), snapshot: result } : null;
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const refOf = (snapshot: string, role: string, name: string): string | null => new RegExp(`${role} "${escape(name)}"(?: \\[(?!ref=)[^\\]]*\\])* \\[ref=(\\w+)\\]`).exec(snapshot)?.[1] ?? null;

interface Task {
  r: LlmRequest;
  c: RuleContext;
  system: string;
  /** 작업을 연 말. */
  said: string;
  intent: Intent | null;
  all: Event[];
  calls: Call[];
  /** 컴퓨터가 마지막으로 켜진 뒤의 호출. 화면 상태와 ref 는 여기서만 읽는다. */
  live: Call[];
}

const CARD_TOOLS = new Set(['approve_card', 'change_work', 'cancel_work']);

function taskOf(r: LlmRequest, c: RuleContext): Task {
  const all = events(r);
  const calls = all.flatMap((e) => (e.kind === 'call' && !e.name.startsWith('set_') && !CARD_TOOLS.has(e.name) ? [e] : []));
  const said = openingSaid(all);
  const resumed = all.findLastIndex((e) => e.kind === 'said' && e.text.startsWith('[재개]'));
  const live = resumed < 0 ? calls : all.slice(resumed + 1).flatMap((e) => (e.kind === 'call' ? [e] : []));
  return { r, c, system: systemText(r), said, intent: intentOf(said), all, calls, live };
}

/** 그만둔다고 이미 알렸으면 글로 끝낸다. 또 부르면 차례가 끝나지 않는다. */
const declined = (t: Task, label: string): Block[] => (t.calls.some((x) => x.name === 'end_declined') ? [text(label)] : [use('end_declined'), text(label)]);

/** 마지막으로 읽은 화면과 그 뒤의 호출. */
function screen(t: Task): { page: Page | null; since: Call[] } {
  const at = t.live.findLastIndex((x) => x.name === 'browser_read' && !x.failed);
  return { page: at < 0 ? null : pageOf(t.live[at]!.result), since: t.live.slice(at + 1) };
}

const read = [use('browser_read')];
const open = (url: string) => [use('browser_open', { url })];
const click = (page: Page, name: string): Block[] | null => {
  const ref = refOf(page.snapshot, 'button', name);
  return ref ? [use('browser_click', { ref })] : null;
};
/** 연습용 가게가 카드를 거절한 화면의 글. */
const CARD_WRONG = '카드 정보가 맞지 않아요';
const PAID_UNKNOWN = '결제가 됐는지 알 수 없어 다시 결제하지 않았어요. 주문 내역에서 확인해 주세요.';
const paidOnce = (x: Call | undefined) => x?.name === 'ask_permission' && x.result.includes('이미 한 번 눌렀다');

/** 마지막으로 페이지를 열려던 두 번이 모두 실패했다. */
const openFailed = (t: Task): boolean => {
  const opens = t.live.filter((x) => x.name === 'browser_open').slice(-2);
  return opens.length === 2 && opens.every((x) => x.failed);
};

/** 막혀서 멈춘 까닭. 마지막으로 값을 넣지 못했으면 그 값의 일이고, 아니면 화면이다. */
function blockedText(t: Task): string {
  if (openFailed(t)) return '페이지를 열지 못해 여기서 멈췄어요.';
  if (screen(t).page?.snapshot.includes(CARD_WRONG)) return `결제에 실패했어요. 가게가 「${CARD_WRONG}」라고 했어요. 저장한 카드를 확인해 주세요.`;
  if (paidOnce(t.calls.findLast((x) => x.name === 'ask_permission'))) return PAID_UNKNOWN;
  const handed = t.calls.findLast((x) => x.name === 'request_takeover')?.result;
  if (handed === TAKEOVER_TIMEOUT_TEXT) return '시간 안에 직접 하지 않아 주문하지 않았어요.';
  if (handed === TAKEOVER_DONE_TEXT && screen(t).page?.url.pathname === '/captcha') return '캡차가 아직 풀리지 않아 주문하지 않았어요.';
  const fill = t.live.findLast((x) => x.name === 'vault_fill');
  if (!fill && handed && handed !== TAKEOVER_DONE_TEXT && handed !== TAKEOVER_DISMISSED_TEXT) return '화면을 넘겨 마치지 못해 주문하지 않았어요.';
  if (!fill || fill.result === '넣었다') return '화면에서 필요한 것을 찾지 못해 여기서 멈췄어요.';
  const field = String(fill.input.field);
  if (field.startsWith('card_')) return '카드를 넣지 못해 결제를 멈췄어요.';
  return `${field === 'password' ? '비밀번호' : '인증번호'}를 넣지 못해 여기서 멈췄어요.`;
}

/** 안 뜬 프레임이 있다는 화면에서 다시 읽는 수의 끝(#346). */
const READ_AGAIN_MAX = 5;

/** 하지 못하고 끝낸다고 알린 뒤에 말한다. 글만 내면 카드가 「완료」가 된다(#337). 아직 뜨는 중인 화면이면 먼저 다시 읽는다. */
const blocked = (t: Task, branch: string): Block[] => {
  const pending = (x: Call | undefined) => x?.name === 'browser_read' && x.result.includes(PENDING_FRAMES_NOTE);
  const waited = t.live.length - 1 - t.live.findLastIndex((x) => !pending(x));
  if (pending(t.live.at(-1)) && waited <= READ_AGAIN_MAX) return read;
  // 화면의 경로와 멈춘 갈래만 적는다. 화면 글·쿼리는 적지 않는다.
  console.warn(`[dev-llm] 멈춤 갈래=${branch} 경로=${screen(t).page?.url.pathname ?? '-'}`);
  return [use('end_declined', { unable: true }), text(blockedText(t))];
};

/** 사용자가 바꿔 말한 것을 순서대로. `at` 은 마지막으로 바꿔 말한 자리. */
function changes(t: Task): { said: string[]; at: number } {
  const said: string[] = [];
  let at = -1;
  t.all.forEach((e, n) => {
    let found: string[] = [];
    if (e.kind === 'said' && e.text.startsWith('[바꿔 말함]')) found = [...(e.text.split('\n')[0] ?? '').matchAll(/「([^」]*)」/g)].map((m) => m[1]!);
    else if (e.kind === 'call' && e.name === 'ask_permission') {
      const free = /사용자가 채팅으로 답했다: 「([\s\S]*?)」/.exec(e.result);
      if (free && !/에 해당/.test(e.result) && !STOP.test(free[1]!)) found = [free[1]!];
    }
    if (found.length > 0) {
      said.push(...found);
      at = n;
    }
  });
  return { said, at };
}

type Answer = 'approved' | 'declined' | null;

/** 바꿔 말한 뒤에 받은 허락의 답. */
function permission(t: Task): Answer {
  const { at } = changes(t);
  const ask = t.all.slice(at + 1).findLast((e) => e.kind === 'call' && e.name === 'ask_permission') as Call | undefined;
  if (!ask) return null;
  if (ask.failed) return /이미 (구매 )?(허락|승인)(을 )?받았다/.test(ask.result) ? 'approved' : null;
  const label = /「([^」]*)」 버튼을 눌렀다/.exec(ask.result)?.[1] ?? /\(「([^」]*)」에 해당\)/.exec(ask.result)?.[1];
  if (label) return DECLINE_LABEL.test(label) ? 'declined' : 'approved';
  return STOP.test(/사용자가 채팅으로 답했다: 「([\s\S]*?)」/.exec(ask.result)?.[1] ?? '') ? 'declined' : null;
}

/** 자율 수준과 예외로 주문 앞에 물을지 정한다. */
export function asksBeforeOrder(system: string): boolean {
  const rules = [...system.matchAll(/^\[\d+\] (.*)$/gm)].map((m) => m[1]!).filter((x) => /주문/.test(x));
  if (rules.some((x) => /(묻지|물어보지|확인\s*없이|바로)/.test(x))) return false;
  if (rules.some((x) => /(물어|묻고|확인|허락)/.test(x))) return true;
  return !/\(ask_when_needed\)/.test(system);
}

/** 승인받은 주문 카드의 물건·수량. 작업을 연 말과 달라도 카드를 따른다(#339). 결제 카드는 아니다. */
function approvedCart(t: Task): Cart | null {
  if (permission(t) !== 'approved') return null;
  const ask = t.all.slice(changes(t).at + 1).findLast((e) => e.kind === 'call' && e.name === 'ask_permission' && !e.failed) as Call | undefined;
  const rows = (ask?.input.rows ?? []) as Array<{ label: string; value: string }>;
  if (rows.some((r) => r.label === '결제 수단')) return null;
  const items = itemsIn(rows.find((r) => r.label === DEV_ORDER_ITEM_LABEL)?.value ?? '');
  return items.length > 0 ? Object.fromEntries(items.map((i) => [i.name, i.qty ?? 1])) : null;
}

const askOrder = (cart: Cart): Block[] => [
  use('ask_permission', {
    emoji: '🛒',
    title: `${cartLine(cart)} 주문`.slice(0, 40),
    rows: [{ label: '가게', value: '쿠키 가게' }, { label: DEV_ORDER_ITEM_LABEL, value: cartLine(cart).slice(0, 80) }, { label: '금액', value: won(totalOf(cart)) }],
    options: [{ label: '주문하기', declines: false }, { label: '주문하지 않기', declines: true }],
  }),
];

/** 부탁 작업의 시스템 프롬프트. 누르기 전에 늘 허락을 받아야 한다(명세 05 §8). */
const PEER_TASK = '부탁을 해 주기로 승인했습니다';

function order(t: Task, cart: Cart): Block[] {
  const shop = t.c.shopUrl;
  const { page, since } = screen(t);
  const numbers = t.calls.flatMap((x) => [...x.result.matchAll(/P-[0-9A-F]{8}/g)].map((m) => m[0]));
  if (page?.url.pathname === '/done') {
    const unasked = t.calls.some((x) => x.name === 'ask_permission') ? '' : ' 확인 없이 바로 진행했어요.';
    return [text(`${cartLine(cart)} 주문했어요.${numbers.length > 0 ? ` 주문 번호는 ${numbers.at(-1)} 이에요.` : ''}${unasked}`)];
  }
  const answer = permission(t);
  if (answer === 'declined') return declined(t, '주문하지 않았어요.');
  if (t.live.length === 0) return open(`${shop}/`);
  if (!page || since.some((x) => x.name !== 'ask_permission' && x.name !== 'end_declined')) return read;
  // 담기 단추부터 막히므로 화면을 연 채 먼저 묻는다.
  if (answer !== 'approved' && t.system.includes(PEER_TASK)) return askOrder(cart);

  const have = (snapshot: string) => Object.fromEntries(ITEMS.flatMap((i) => {
    const q = new RegExp(`${i.name} × (\\d+)`).exec(snapshot)?.[1];
    return q ? [[i.name, Number(q)]] : [];
  })) as Cart;
  if (page.url.pathname === '/cart') {
    const now = have(page.snapshot);
    const extra = ITEMS.find((i) => (now[i.name] ?? 0) > (cart[i.name] ?? 0));
    if (extra) return click(page, `${extra.name} 빼기`) ?? blocked(t, 'cart-remove');
    if (ITEMS.some((i) => (now[i.name] ?? 0) < (cart[i.name] ?? 0))) return open(`${shop}/`);
    if (answer !== 'approved' && asksBeforeOrder(t.system)) return askOrder(cart);
    return click(page, '주문하기') ?? blocked(t, 'order-button');
  }
  if (page.url.pathname !== '/') return open(`${shop}/`);

  // 가게 첫 화면에는 담은 수만 보인다: 마지막으로 읽은 장바구니에 그 뒤에 담은 것을 더해 모자란 것을 센다.
  const cartAt = t.live.findLastIndex((x) => x.name === 'browser_read' && pageOf(x.result)?.url.pathname === '/cart');
  const held: Cart = cartAt < 0 ? {} : have(t.live[cartAt]!.result);
  const added = t.live.slice(cartAt + 1).flatMap((x) => {
    if (x.name !== 'browser_click' || x.failed) return [];
    return ITEMS.filter((i) => addRef(page.snapshot, i.name) === x.input.ref).map((i) => i.name);
  });
  const missing = ITEMS.find((i) => (cart[i.name] ?? 0) > (held[i.name] ?? 0) + added.filter((n) => n === i.name).length);
  if (!missing) return open(`${shop}/cart`);
  const ref = addRef(page.snapshot, missing.name);
  return ref ? [use('browser_click', { ref })] : blocked(t, 'click-ref');
}

/** 가게 첫 화면에서 그 물건의 「장바구니 담기」. */
const addRef = (snapshot: string, item: string): string | null => {
  const at = snapshot.indexOf(`article "${item}"`);
  return at < 0 ? null : refOf(snapshot.slice(at), 'button', '장바구니 담기');
};

const resultOf = (t: Task, name: string): Call | undefined => t.calls.findLast((x) => x.name === name);

/** 「로그인 방법 골라서」에서 여쭙는 방법. 아이디·비밀번호만 연습용 쇼핑몰에서 된다. */
const LOGIN_CHOICE = { methods: ['아이디·비밀번호', '구글'], others: ['네이버', '카카오'] };

/** 고른 답(버튼 또는 채팅)의 첫 줄. 아직 여쭙지 않았으면 null. */
const chosenLogin = (t: Task): string | null => {
  const result = resultOf(t, 'choose_login_method')?.result;
  return result === undefined ? null : (/「([^」]*)」/.exec(result.split('\n')[0]!)?.[1] ?? '');
};

/** 다른 서비스를 골랐을 때의 답. 아니면 null. */
const otherService = (t: Task): string | null => {
  const chosen = chosenLogin(t);
  if (chosen === null || /아이디|비밀번호|이메일|그만|취소|않/.test(chosen)) return null;
  const name = [...LOGIN_CHOICE.methods, ...LOGIN_CHOICE.others].find((m) => chosen.includes(m));
  return `${name ? `「${name}」` : '그'} 로그인은 연습용이라 할 수 없어요.`;
};

function login(t: Task, account: string, choose = false): Block[] {
  const has = (name: string) => t.r.tools?.some((x) => x.name === name);
  if (!has('vault_fill')) return [text('지금은 로그인을 할 수 없어요.')];
  const { page, since } = screen(t);
  const access = resultOf(t, 'request_access');
  const asked = t.calls.findLast((x) => x.name === 'request_login' || x.name === 'request_code');
  if (asked && /^dismissed/.test(asked.result)) return declined(t, '로그인하지 않았어요.');
  if (asked && /^forgot/.test(asked.result)) return [text('비밀번호를 모르시면 가게의 비밀번호 찾기에서 새로 정하신 뒤 다시 시켜 주세요.')];
  if (asked && /답하지 않아/.test(asked.result)) return [text('인증번호를 받지 못해 여기까지 했어요. 다시 부탁하시면 이어 갈게요.')];
  const last = t.live.at(-1);
  if (last?.name === 'vault_fill' && /접근이 꺼져/.test(last.result)) return [use('request_access')];
  if (access && t.live.at(-1) === access && !/^on/.test(access.result) && !/켜져 있/.test(access.result)) return [text('접근이 꺼져 있어 로그인하지 않았어요.')];
  if (t.live.length === 0) return open(`${t.c.shopUrl}/login`);
  if (!page || since.some((x) => x.name === 'browser_click' || x.name === 'browser_open')) return read;
  if (page.url.pathname === '/account') return [text('로그인했어요.')];

  const saved = new RegExp(`^- \\[([^\\]]+)\\] 로그인 「${escape(page.url.hostname)}」 — 아이디 「${escape(account)}」(.*)$`, 'm').exec(t.system);
  const fromCard = /^saved: (\S+?), 아이디 「([^」]*)」/.exec(resultOf(t, 'request_login')?.result ?? '');
  const item = fromCard?.[1] ?? saved?.[1];

  if (page.url.pathname === '/login') {
    if (choose && has('choose_login_method')) {
      const chosen = chosenLogin(t);
      if (chosen === null) return [use('choose_login_method', LOGIN_CHOICE)];
      if (/그만|취소|않/.test(chosen)) return declined(t, '로그인하지 않았어요.');
      const other = otherService(t);
      if (other) return t.calls.some((x) => x.name === 'end_declined') ? [text(other)] : [use('end_declined', { unable: true }), text(other)];
    }
    // 틀렸다는 화면이면 한 번 다시 묻는다. 방금 새로 받았으면 그 값을 넣어 본다.
    const failed = /맞지 않/.test(page.snapshot) && !since.some((x) => x.name === 'request_login');
    if (!item || failed) return [use('request_login')];
    const id = refOf(page.snapshot, 'textbox', '아이디');
    const password = refOf(page.snapshot, 'textbox', '비밀번호');
    if (!id || !password) return blocked(t, 'login-fields');
    if (!since.some((x) => x.name === 'browser_type')) return [use('browser_type', { ref: id, text: fromCard?.[2] ?? account })];
    const fill = since.findLast((x) => x.name === 'vault_fill');
    if (!fill || /접근이 켜졌|^on/.test(since.at(-1)!.result)) return [use('vault_fill', { refs: [password], item, field: 'password' })];
    if (fill.result !== '넣었다') return blocked(t, 'login-fill');
    return click(page, '로그인') ?? blocked(t, 'login-button');
  }

  // 인증번호 화면.
  const fill = since.findLast((x) => x.name === 'vault_fill');
  if (fill?.result === '넣었다') return click(page, '확인') ?? blocked(t, 'code-button');
  const sms = page.snapshot.includes('인증번호 1번째 자리');
  const refs = sms ? [1, 2, 3, 4, 5, 6].map((n) => refOf(page.snapshot, 'textbox', `인증번호 ${n}번째 자리`)) : [refOf(page.snapshot, 'textbox', '인증번호')];
  if (refs.some((x) => !x)) return blocked(t, 'code-fields');
  const wrong = /맞지 않/.test(page.snapshot);
  const code = since.findLast((x) => x.name === 'request_code');
  const ready = /^ready: (\S+)/.exec(code?.result ?? '')?.[1];
  if (ready) return fill ? blocked(t, 'code-again') : [use('vault_fill', { refs, item: ready, field: 'value' })];
  if (!sms && !wrong && item && saved?.[2]?.includes('2단계 키 있음') && !fill) return [use('vault_fill', { refs, item, field: 'totp' })];
  return [use('request_code', { channel: sms ? 'sms' : 'app', ...(wrong ? { wrong: true } : {}) })];
}

function pay(t: Task, other: boolean): Block[] {
  const has = (name: string) => t.r.tools?.some((x) => x.name === name);
  if (!has('vault_fill')) return [text('지금은 결제를 할 수 없어요.')];
  const url = `${other ? t.c.otherShopUrl : t.c.shopUrl}/checkout`;
  const { page, since } = screen(t);
  const asked = resultOf(t, 'request_card');
  const refused = [asked, ...t.calls.filter((x) => x.name === 'vault_fill')].some((x) => x && (/^dismissed/.test(x.result) || /넣지 않겠다고/.test(x.result)));
  if (refused || permission(t) === 'declined') return declined(t, '결제하지 않았어요.');
  if (t.live.length === 0) return open(url);
  if (page?.snapshot.includes('결제 완료')) return [text('쿠키 세트 12,000원 결제했어요.')];
  if (!page || since.some((x) => x.name === 'browser_click' || x.name === 'browser_open')) return read;

  const refs = [1, 2, 3, 4].map((n) => refOf(page.snapshot, 'textbox', `카드 번호 ${n}번째 칸`));
  const cvc = refOf(page.snapshot, 'textbox', 'CVC');
  const exp = refOf(page.snapshot, 'textbox', '유효기간 (MM/YY)');
  const holder = refOf(page.snapshot, 'textbox', '카드 명의자');
  if (refs.some((x) => !x) || !cvc || !exp || !holder) return blocked(t, 'card-fields');

  const fromCard = /^saved: (\S+?), 끝 네 자리 (\S+) · 유효기간 (\S+) · 명의자 「([^」]*)」/.exec(asked?.result ?? '');
  const saved = /^- \[([^\]]+)\] 카드 끝 (\S+), ([^,]+), 명의 「([^」]*)」/m.exec(t.system);
  const card = fromCard ?? saved;
  if (!card) return [use('request_card')];
  const [, item, last4, expiry, name] = card;

  const fills = since.filter((x) => x.name === 'vault_fill');
  const lastFill = fills.at(-1);
  const after = since.at(-1);
  const purchase = { title: '쿠키 세트 결제', lines: ['쿠키 세트 12,000원'] };
  const askPay = (more: Record<string, unknown> = {}) => [use('ask_permission', {
    emoji: '💳',
    title: '쿠키 세트 결제',
    rows: [{ label: DEV_ORDER_ITEM_LABEL, value: '쿠키 세트 1개' }, { label: '금액', value: '12,000원' }, { label: '결제 수단', value: `저장한 카드 끝 ${last4}` }],
    options: [{ label: '결제하기', declines: false }, { label: '결제하지 않기', declines: true }],
    ...more,
  })];
  if (paidOnce(after)) return [use('end_declined', { unable: true }), text(PAID_UNKNOWN)];
  // 가게가 거절했다: 실패를 적은 카드로 한 번 더 묻고, 또 거절되면 멈춘다. 다시 허락받은 뒤에는 구매를 싣지 않고 넣는다.
  const wrong = page.snapshot.includes(CARD_WRONG);
  const retrying = wrong && since.some((x) => x.name === 'ask_permission');
  if (wrong && !retrying) return t.calls.some((x) => x.name === 'ask_permission' && x.input.previous === 'failed') ? blocked(t, 'card-rejected') : askPay({ previous: 'failed', failure: CARD_WRONG });
  const number = (withPurchase: boolean) => [use('vault_fill', { refs, item, field: 'card_number', ...(withPurchase ? { purchase } : {}) })];
  if (after?.name === 'request_access') return /^on|켜져 있/.test(after.result) ? number(!since.some((x) => /^확인했다/.test(x.result))) : [text('접근이 꺼져 있어 결제하지 않았어요.')];
  if (!lastFill) return number(!retrying);
  // 접근이 꺼져 있어 허락 카드를 띄우지 않았다: 접근 카드부터 띄우고, 켜지면 다시 묻는다.
  if (after?.name === 'ask_permission' && /request_access 를 먼저/.test(after.result)) return [use('request_access')];
  if (after?.name === 'ask_permission') return number(false);
  if (/^확인했다/.test(lastFill.result)) return number(false);
  if (/접근이 꺼져/.test(lastFill.result)) return [use('request_access')];
  if (/구매 허락은 받지 않았다|구매 허락은 따로/.test(lastFill.result)) {
    return askPay();
  }
  if (lastFill.result !== '넣었다') return blocked(t, 'card-fill');
  if (!fills.some((x) => x.input.field === 'card_cvc')) return [use('vault_fill', { refs: [cvc], item, field: 'card_cvc' })];
  const typed = since.filter((x) => x.name === 'browser_type').map((x) => x.input.ref);
  if (!typed.includes(exp)) return [use('browser_type', { ref: exp, text: expiry })];
  if (!typed.includes(holder)) return [use('browser_type', { ref: holder, text: name })];
  // 저장한 우편번호가 있고 화면에 칸이 있으면 적는다.
  const cardLine = fromCard ? (asked?.result ?? '') : (t.system.slice(saved!.index).split('\n')[0] ?? '');
  const zip = /우편번호 「([^」]*)」/.exec(cardLine)?.[1];
  const zipField = refOf(page.snapshot, 'textbox', '우편번호');
  if (zip && zipField && !typed.includes(zipField)) return [use('browser_type', { ref: zipField, text: zip })];
  return click(page, '결제하기') ?? blocked(t, 'pay-button');
}

function secret(t: Task, label: string, once: boolean): Block[] {
  if (!t.r.tools?.some((x) => x.name === 'request_secret')) return [text('지금은 비밀 정보를 받을 수 없어요.')];
  const asked = resultOf(t, 'request_secret');
  if (!asked) return [use('request_secret', { label, ...(once ? { once: true } : {}) })];
  if (/^(saved|ready):/.test(asked.result)) return [text(`${label} 받았어요.`)];
  if (/^dismissed/.test(asked.result)) return declined(t, '받지 않았어요.');
  return [text('비밀 정보를 받지 못했어요.')];
}

function report(t: Task, long: boolean): Block[] {
  const { page, since } = screen(t);
  const written = since.filter((x) => x.name === 'file_write');
  if (t.live.length === 0) return open(`${t.c.shopUrl}/`);
  if (!page) return read;
  const lines = ITEMS.map((i) => `- ${i.name}: ${won(i.price)}`).join('\n');
  const path = long ? 'long-report.md' : 'shop-report.md';
  if (written.length === 0) {
    const body = long ? Array.from({ length: 40 }, (_, n) => `## ${n + 1}. 물건과 가격\n\n${lines}\n`).join('\n') : `${lines}\n`;
    return [use('file_write', { path, content: `# 쿠키 가게\n\n${body}`.slice(0, 4000) })];
  }
  if (long && written.length === 1) return [use('file_write', { path, content: `\n## 덧붙임\n\n${lines}\n`, append: true })];
  return [text(written.every((x) => !x.failed) ? `쿠키 가게를 정리해 ${path} 에 남겼어요.\n${lines}` : '문서를 쓰지 못했어요.')];
}

/** `[단계]` 작업: 세 단계를 선언하고 화면을 읽을 때마다 하나씩 끝낸다. */
const STEPS = ['가게 열기', '물건 확인', '정리'];
function steps(t: Task): Block[] {
  if (t.live.length === 0) return open(`${t.c.shopUrl}/`);
  const reported = t.calls.filter((x) => x.name === 'report_progress').length;
  if (reported === 0) return [use('report_progress', { plan: STEPS })];
  if (reported > STEPS.length) return [text('세 단계를 모두 끝냈어요.')];
  return t.live.at(-1)!.name === 'browser_read' ? [use('report_progress', { done: reported })] : read;
}

/** 가짜 캡차: 한 번 읽고 넘긴 뒤, 「다 했어요」면 같은 화면에서 이어 주문한다. */
function captcha(t: Task): Block[] {
  const asked = resultOf(t, 'request_takeover');
  if (asked?.result === TAKEOVER_DISMISSED_TEXT) return declined(t, '직접 하기를 그만두셔서 주문하지 않았어요.');
  if (asked?.result === TAKEOVER_DONE_CLOSING_TEXT) return [text('화면이 닫혀 이어서 할 수 없어요. 주문 내역을 확인해 주세요.')];
  if (asked && asked.result !== TAKEOVER_DONE_TEXT) return [use('end_declined', { unable: true }), text(blockedText(t))];
  if (t.live.length === 0) return open(`${t.c.shopUrl}/captcha`);
  // 서버가 주문 누름을 막았으면 허락을 받고 다시 누른다.
  if (resultOf(t, 'browser_click')?.result === PAY_APPROVAL_TEXT) {
    const answer = permission(t);
    if (answer === 'declined') return declined(t, '주문하지 않았어요.');
    if (!answer) return [use('ask_permission', { emoji: '🛒', title: '쿠키 가게 주문', rows: [{ label: '가게', value: '쿠키 가게' }], options: [{ label: '주문하기', declines: false }, { label: '주문하지 않기', declines: true }] })];
  }
  const { page, since } = screen(t);
  if (!page || since.some((x) => x.name === 'browser_click' || x.name === 'request_takeover')) return read;
  if (page.url.pathname === '/done') {
    const number = /P-[0-9A-F]{8}/.exec(page.snapshot)?.[0];
    return [text(`주문했어요.${number ? ` 주문 번호는 ${number} 이에요.` : ''}`)];
  }
  const order = click(page, '주문하기');
  if (order) return order;
  if (asked) return blocked(t, 'asked');
  if (!t.r.tools?.some((x) => x.name === 'request_takeover')) return [use('end_declined', { unable: true }), text('지금은 화면을 넘길 수 없어요.')];
  return [use('request_takeover', { reason: '캡차가 나왔어요' })];
}

function task(r: LlmRequest, c: RuleContext): Block[] {
  const t = taskOf(r, c);
  const stopped = t.all.findLastIndex((e) => e.kind === 'said' && e.text.startsWith('[그만둠]'));
  if (stopped >= 0) {
    const done = pageOf(t.live.findLast((x) => x.name === 'browser_read')?.result ?? '')?.url.pathname === '/done';
    return done ? [text('그만두라고 하시기 전에 이미 주문이 끝났어요.')] : declined(t, '여기서 그만뒀어요. 주문이나 결제는 하지 않았어요.');
  }
  const end = t.live.at(-1);
  if (end?.name === 'end_declined' && end.input.unable === true) return [text(otherService(t) ?? blockedText(t))];
  // 허락 요청이 한도로 거절됐으면 움직이지 않고 끝낸다.
  const asked = t.all.slice(changes(t).at + 1).findLast((e) => e.kind === 'call' && e.name === 'ask_permission') as Call | undefined;
  if (asked?.failed && LIMIT_REFUSAL.test(asked.result)) return [text('답을 기다리는 허락이 많아 진행하지 않았어요. 열린 허락 카드에 먼저 답해 주세요.')];
  // 거듭 실패하면 같은 호출을 되풀이하지 않는다.
  if (t.live.length >= 3 && t.live.slice(-3).every((x) => x.failed)) return blocked(t, 'failed-three');
  // 열기 실패 사이에 읽기가 성공하면 위에 걸리지 않고 단계 한도까지 간다.
  if (openFailed(t)) return blocked(t, 'open-failed');
  if (taskMarkerOf(t.r) === '오래' && t.live.length > 0 && t.calls.length < LONG_CALLS) return read;
  if (taskMarkerOf(t.r) === '단계' && t.r.tools?.some((x) => x.name === 'report_progress')) return steps(t);
  const approved = approvedCart(t);
  if (approved) return order(t, approved);
  switch (t.intent?.kind) {
    case 'order':
      return order(t, changes(t).said.reduce(changeCart, t.intent.cart));
    case 'login':
      return login(t, t.intent.account, t.intent.choose);
    case 'pay':
      return pay(t, t.intent.other);
    case 'secret':
      return secret(t, t.intent.label, t.intent.once);
    case 'research':
      return report(t, false);
    case 'document':
      return report(t, true);
    case 'captcha':
      return captcha(t);
    default:
      return [text('알겠어요.')];
  }
}

/** MCP 서버를 잇는 연결 작업(명세 23 §6): 열려 있는 로그인·인증번호 화면을 카드로 지난다. */
const MCP_LOGIN = 'MCP 서버를 연결하려고 로그인 화면을 지나는 일';

/** 동의 허락 관문의 판정(명세 23 §6): 권한이 적힌 화면의 누름만 내주는 것이다. 계정과 scope 풀이는 화면의 글에서 읽는다. */
function mcpConsentJudge(content: string): Block[] {
  const screen = JSON.parse(content.replace(/^「|」$/g, '')) as { names?: string; text?: string; scopes?: string[] };
  const page = screen.text ?? '';
  const explain = Object.fromEntries((screen.scopes ?? []).flatMap((scope) => {
    const line = new RegExp(`([^\\n()]+) \\(${escape(scope)}\\)`).exec(page)?.[1]?.trim();
    return line ? [[scope, line]] : [];
  }));
  return [text(JSON.stringify({ grants: /허용|승인/.test(screen.names ?? '') || /권한을 요청/.test(page), account: /([\w.+-]+@[\w-]+(?:\.[\w-]+)+) 계정/.exec(page)?.[1] ?? null, explain }))];
}

function mcpLogin(r: LlmRequest, c: RuleContext): Block[] {
  const t = taskOf(r, c);
  const stop = [text('로그인 화면을 지나지 못했어요.')];
  const asks = (x: Call) => x.name === 'request_login' || x.name === 'request_code' || x.name === 'confirm_on_device';
  if (t.live.some((x) => asks(x) && /^(dismissed|forgot)/.test(x.result))) return stop;
  const { page, since } = screen(t);
  // 카드를 기다리는 동안 화면이 새로 열렸을 수 있어, 답을 받으면 다시 읽는다.
  if (!page || since.some((x) => x.name === 'browser_click' || asks(x))) return read;
  // 마지막으로 누른 뒤의 호출: 지금 화면에서 한 일이다.
  const here = t.live.slice(t.live.findLastIndex((x) => x.name === 'browser_click') + 1);
  const wrong = /맞지 않/.test(page.snapshot);
  const fill = since.findLast((x) => x.name === 'vault_fill');
  const password = refOf(page.snapshot, 'textbox', '비밀번호');
  if (password) {
    const id = refOf(page.snapshot, 'textbox', '아이디');
    const fromCard = /^saved: (\S+?), 아이디 「([^」]*)」/.exec(resultOf(t, 'request_login')?.result ?? '');
    const saved = new RegExp(`^- \\[([^\\]]+)\\] 로그인 「${escape(page.url.hostname)}」 — 아이디 「([^」]*)」`, 'm').exec(t.system);
    const item = fromCard?.[1] ?? saved?.[1];
    if (!id) return stop;
    if (!item || (wrong && !here.some((x) => x.name === 'request_login'))) return [use('request_login')];
    if (!since.some((x) => x.name === 'browser_type')) return [use('browser_type', { ref: id, text: fromCard?.[2] ?? saved![2]! })];
    if (!fill) return [use('vault_fill', { refs: [password], item, field: 'password' })];
    return (fill.result === '넣었다' && click(page, '로그인')) || stop;
  }
  // 다른 기기 승인: 확인 카드를 받은 뒤 계속을 누른다.
  const number = /휴대폰에 온 알림에서 (\d+)/.exec(page.snapshot)?.[1];
  if (number) {
    if (!here.some((x) => x.name === 'confirm_on_device')) return [use('confirm_on_device', { number: Number(number) })];
    return click(page, '계속') || stop;
  }
  // 동의 화면: 허용을 그대로 누른다. 누르기 전에 서버가 카드로 묻는다.
  const allow = /권한을 요청/.test(page.snapshot) ? click(page, '허용') : null;
  if (allow) return allow;
  const code = refOf(page.snapshot, 'textbox', '인증번호 6자리');
  if (!code) return stop;
  if (fill) return (fill.result === '넣었다' && click(page, '확인')) || stop;
  const ready = /^ready: (\S+)/.exec(here.findLast((x) => x.name === 'request_code')?.result ?? '')?.[1];
  if (ready) return [use('vault_fill', { refs: [code], item: ready, field: 'value' })];
  return [use('request_code', { channel: 'app', ...(wrong ? { wrong: true } : {}) })];
}

/** 인사와 그 밖의 말. 언어는 안내의 언어 지시를 따른다. */
function smallTalk(said: string, system: string): string {
  const lang = system.includes('Reply in English') ? 'en' : system.includes('日本語') ? 'ja' : system.includes('繁體中文') ? 'zh' : system.includes('Türkçe') ? 'tr' : 'ko';
  if (/^(안녕(하세요)?|hi|hello|hey|こんにちは)[\s!.~?！。]*$/i.test(said)) return { ko: '안녕하세요. 무엇을 도와드릴까요?', en: 'Hello. How can I help?', ja: 'こんにちは。何をお手伝いしましょうか。', zh: '你好。需要我幫什麼？', tr: 'Merhaba. Nasıl yardımcı olayım?' }[lang];
  const heard = said.replace(/\?/g, '').slice(0, 60);
  if (lang === 'en') return `You said “${heard}”.`;
  if (lang === 'ja') return `「${heard}」ですね。`;
  if (lang === 'zh') return `你說了「${heard}」。`;
  if (lang === 'tr') return `“${heard}” dedin.`;
  const last = heard.charCodeAt(heard.length - 1) - 0xac00;
  return `「${heard}」${last >= 0 && last < 11172 && last % 28 > 0 ? '이라고' : '라고'} 하셨네요.`;
}

/** start.sh 의 스텁이 답 앞에 붙이는 말. 언어는 안내의 언어 지시를 따른다. */
const stubLabel = (system: string): string => (system.includes('Reply in English') ? '(Test) ' : system.includes('日本語') ? '(テスト用) ' : system.includes('繁體中文') ? '（測試用）' : system.includes('Türkçe') ? '(Deneme) ' : '(시험용) ');

export function reply(r: LlmRequest, c: RuleContext): Block[] {
  const tools = new Set(r.tools?.map((t) => t.name));
  const system = systemText(r);
  const content = textOf(r.messages.at(-1)?.content);
  if (isGuard(system)) return guardPass();
  if (isNotePermits(system)) return notePermits(content);
  if (isStripNever(system)) return stripStub(content);
  if (isPayCheck(system)) return payCheck(content);
  if (tools.size === 0 && isPeerReader(system)) return readPeerStub(content);
  if (isSpeaker(system)) return speak(r, system, events(r).flatMap((e) => (e.kind === 'said' ? [e.text] : [])));
  if (system.startsWith('아래 대화와 할 일을 보고')) {
    const said = /이번 말: (.*)/.exec(content)?.[1] ?? '';
    return [text(titleOf(said))];
  }
  if (system.startsWith('맡은 일의 지금 제목과')) {
    const asked = [...content.matchAll(/^허락 카드: (.*) \(/gm)].at(-1)?.[1];
    return [text(asked ? `🛒 ${asked}` : (/지금 제목: (.*)/.exec(content)?.[1] ?? '📄 문서 정리'))];
  }
  // 허락의 답에 섞인 규칙 말.
  if (system.startsWith('사용자의 말은 허락 요청에 대한 답')) return settingCalls(unmark(lastLine(withoutNow(content))), system);
  if (system.includes(MCP_LOGIN)) return mcpLogin(r, c);
  if (system.startsWith('자료는 MCP 서버를 연결하는 로그인 브라우저')) return mcpConsentJudge(content);
  // 연결 직후의 읽기(명세 23 §6): 읽기 도구 하나를 부르고, 결과의 첫 줄을 요약으로 낸다.
  if (system.startsWith('사용자가 방금 연결한 서버다')) return r.tools?.[0] ? [use(r.tools[0].name, {})] : [text('')];
  if (system.startsWith('자료는 방금 연결한 서버의 읽기 도구')) return [text(`${stubLabel(system)}${content.replace(/^「|」$/g, '').split('\n')[0]!}`)];
  const blocks = featureReply(r, latestSaid(r), system, tools) ?? (tools.has('end_declined') ? task(r, c) : chat(r, c));
  // 도구 없는 호출은 서버가 값으로 읽는다.
  if (!c.label || tools.size === 0) return blocks;
  return blocks.map((b) => (b.type === 'text' ? { ...b, text: stubLabel(system) + b.text } : b));
}
