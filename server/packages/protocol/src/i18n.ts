import type { Bundle, BundleNode } from './bundle.js';
import { LITERAL_KEYS } from './bundle.js';
import { CATALOG } from './i18nCatalog.js';
import { CATALOG_ZH_TR } from './i18nCatalogZhTr.js';

/** 서버가 만드는 글의 언어(명세 16 §10). 글은 한국어로 만들고 나가는 경계에서 옮긴다. */
export const LOCALES = ['ko', 'en', 'ja', 'zh-Hant', 'tr'] as const;
export type Locale = (typeof LOCALES)[number];
/** 한국어 원문에서 옮겨 가는 말. */
export type Translated = Exclude<Locale, 'ko'>;
const TRANSLATED = LOCALES.filter((l): l is Translated => l !== 'ko');

/** `Accept-Language` 의 앞 언어. 모르면 한국어. 중국어는 번체(`Hant`, 또는 글자 표기 없이 대만·홍콩·마카오)만 옮긴다. */
export function localeOf(header: string | null | undefined): Locale {
  const [language, ...rest] = (header ?? '').split(/[,;]/)[0]!.trim().toLowerCase().split(/[-_]/);
  if (language === 'en' || language === 'ja' || language === 'tr') return language;
  const traditional = rest.includes('hant') || (!rest.includes('hans') && rest.some((part) => part === 'tw' || part === 'hk' || part === 'mo'));
  return language === 'zh' && traditional ? 'zh-Hant' : 'ko';
}

const HANGUL = /[가-힣]/;
const SLOT = /\{(\d+)\}/g;
/** 틀의 한글이 이보다 적으면 빈칸에 한국어가 남는 맞춤은 버린다(사용자가 쓴 글에 잘못 맞지 않게). */
const SHORT = 5;
/** 서버가 틀의 빈칸에 넣는 짧은 낱말. 그 밖의 짧은 값은 이름일 수 있어 옮기지 않는다. */
const SLOT_WORDS = new Set(['주문', '구매', '결제', '예약', '신청', '가게의 ', '한 번', '메일을', '일정을', '구글을', '메일과 ', '일정과 ', '비밀 정보']);
const DAY = '\\d{1,2}월 \\d{1,2}일(?: \\([일월화수목금토]\\))?';
const TIME = '(?:오전|오후) \\d{1,2}시(?: \\d{1,2}분)?';
/** 서버가 만든 날짜·시각 꼴. 짧아도 빈칸·마디에서 옮긴다. */
const WHEN = new RegExp(`^(?:${DAY}(?: \\d{2}:\\d{2}| ${TIME})?|${TIME})$`);
const hangulCount = (text: string): number => [...text].filter((c) => HANGUL.test(c)).length;

const WEEKDAYS = '일월화수목금토';
const WEEKDAY_NAMES: Record<Translated, readonly string[]> = {
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
  ja: ['日', '月', '火', '水', '木', '金', '土'],
  'zh-Hant': ['日', '一', '二', '三', '四', '五', '六'],
  tr: ['Paz', 'Pzt', 'Sal', 'Çar', 'Per', 'Cum', 'Cmt'],
};

type Pair = Record<Translated, string>;
type Pattern = Pair & { parts: string[]; regex: RegExp; slots: number[]; weekdays: number[]; weight: number; short: boolean; label: boolean };

/** 카드의 「라벨: 말」 틀. 라벨은 빈칸의 말이 한글이어도 옮기고, 말은 표에 그대로 있을 때만 옮긴다. */
const LABEL_PATTERNS = new Set(['내 답: {0}', '상대 답: {0}']);

const exact = new Map<string, Pair>();
const patterns: Pattern[] = [];

const zhTr = new Map(CATALOG_ZH_TR.map(([ko, zhHant, tr]) => [ko, { zhHant, tr }]));

for (const [ko, en, ja] of CATALOG) {
  // 번체 중국어·튀르키예어가 아직 없는 글은 영어로 읽는다.
  const pair: Pair = { en, ja, 'zh-Hant': zhTr.get(ko)?.zhHant ?? en, tr: zhTr.get(ko)?.tr ?? en };
  if (!ko.match(SLOT)) {
    exact.set(ko, pair);
    continue;
  }
  const slots: number[] = [];
  const seen: number[] = [];
  const source = ko
    .split(SLOT)
    .map((part, i) => {
      if (i % 2 === 0) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const slot = Number(part);
      const at = seen.indexOf(slot);
      if (at >= 0) return `\\${at + 1}`;
      seen.push(slot);
      slots.push(slot);
      return '([\\s\\S]*?)';
    })
    .join('');
  const literal = ko.replace(SLOT, '');
  const weekdays = slots.filter((n) => ko.includes(`({${n}})`) || ko.includes(`{${n}}요일`));
  const label = LABEL_PATTERNS.has(ko);
  patterns.push({ label, parts: ko.split(SLOT).filter((part, i) => i % 2 === 0 && part), weekdays, ...pair, regex: new RegExp(`^${source}$`), slots, weight: literal.length, short: !label && [...literal].filter((c) => HANGUL.test(c)).length < SHORT });
}
patterns.sort((a, b) => b.weight - a.weight);

/** 빈칸에 긴 글이 들어갈 몫까지 넉넉히 잡는다. 이보다 긴 글은 틀에 맞추지 않는다(빈칸이 여럿인 틀은 긴 글에서 느리다). */
const LONGEST = Math.max(1000, 4 * Math.max(...CATALOG.map(([ko]) => ko.length)));

const fill = (text: string, args: ReadonlyMap<number, string>): string => text.replace(SLOT, (all, n: string) => args.get(Number(n)) ?? all);

function one(locale: Translated, text: string): string | null {
  const found = exact.get(text);
  if (found) return found[locale];
  if (text.length > LONGEST) return null;
  for (const p of patterns) {
    if (!p.parts.every((part) => text.includes(part))) continue;
    const m = p.regex.exec(text);
    if (!m) continue;
    const day = (slot: number, v: string) => (p.weekdays.includes(slot) && v.length === 1 && WEEKDAYS.includes(v) ? WEEKDAY_NAMES[locale][WEEKDAYS.indexOf(v)]! : WHEN.test(v) ? (one(locale, v) ?? undefined) : undefined);
    const args = new Map(p.slots.map((slot, i) => [slot, day(slot, m[i + 1]!) ?? (!p.label && hangulCount(m[i + 1]!) < SHORT && !SLOT_WORDS.has(m[i + 1]!) ? m[i + 1]! : (exact.get(m[i + 1]!)?.[locale] ?? m[i + 1]!))]));
    if (p.short && [...args.values()].some((v, i) => HANGUL.test(m[i + 1]!) && day(p.slots[i]!, m[i + 1]!) === undefined)) continue;
    return fill(p[locale], args);
  }
  return null;
}

const ENGLISH_WORD = /(?<![A-Za-z])(?:the|a|an|at|to|for|of|is|are|please|can|you|me|my|i|it|what|how|and|with|under|on|in)(?![A-Za-z])/i;

/** 다른 라틴 글에는 거의 없는 튀르키예어 글자. */
const TURKISH_ONLY = /[ğışİĞŞ]/;
/** 프랑스어·독일어에도 있는 글자라 영어 낱말이 없을 때만 튀르키예어로 본다. */
const TURKISH_SHARED = /[çöüÇÖÜ]/;

/**
 * 사용자가 한 말이 어느 말인가. 글자가 없으면(숫자·이모지·주소뿐) null. 옮긴 말(「」·따옴표 안)과 주소는 보지 않는다.
 * 한자만 있으면 화면 언어([screen])를 따르고, 화면 언어를 모르면 일본어다.
 */
export function languageOf(said: string, screen?: Locale | null): Locale | null {
  const own = said.replace(/「[^」]*」|"[^"]*"|https?:\/\/\S+/g, ' ');
  const text = /\p{L}/u.test(own) ? own : said;
  const hangul = hangulCount(text);
  const kana = [...text.matchAll(/[\u3041-\u30ff]/g)].length;
  if (kana > hangul) return 'ja';
  const latin = /[A-Za-z]/.test(text);
  // 한국어 문장에 튀르키예어 이름만 섞인 말은 한국어다.
  if (TURKISH_ONLY.test(text) && [...text.matchAll(/\p{Script=Latin}/gu)].length > 3 * hangul) return 'tr';
  // 영어 문장에 한글 이름만 섞인 말은 영어다.
  if (hangul > 0) return latin && ENGLISH_WORD.test(text) ? 'en' : 'ko';
  if (/\p{Script=Han}/u.test(text)) return screen ?? 'ja';
  if (TURKISH_SHARED.test(text) && !ENGLISH_WORD.test(text)) return 'tr';
  return latin ? 'en' : null;
}

/** 「 · 」로 이은 줄의 한 마디. 「~」로 이은 날짜·시각은 양쪽을 옮긴다. */
function segment(locale: Translated, text: string): string {
  const range = text.split('~');
  if (range.length === 2 && range.every((v) => WHEN.test(v))) return range.map((v) => one(locale, v) ?? v).join('~');
  // 통화 결과의 조건 줄은 확인 카드와 같은 꼴로 옮긴다.
  if (CARD_DATE.test(text)) return cardTerms(locale, text);
  return one(locale, text) ?? (UNDER_NAME.test(text) ? cardTerms(locale, text) : text);
}
const CARD_DATE = new RegExp(`^\\d{1,2}월 \\d{1,2}일 \\([${WEEKDAYS}]\\)`);
const UNDER_NAME = /^[^.!?]{1,30} 이름으로$/;

/** 맞는 틀이 없는 줄은 서버가 마디를 이어 만든 것일 수 있다(「가게 이름 · 결과」). */
const line = (locale: Translated, text: string): string => one(locale, text) ?? text.split(' · ').map((part) => segment(locale, part)).join(' · ');

/** 표에 없는 글(사용자·모델이 쓴 글)은 그대로 둔다. */
export function localize(locale: Locale, text: string): string {
  // 표의 원문은 모두 한글이 있다.
  if (locale === 'ko' || !HANGUL.test(text)) return text;
  return one(locale, text) ?? text.split('\n').map((each) => line(locale, each)).join('\n');
}

/** 서버가 만든 글인지 본다. 말풍선은 옮겨 저장하므로 저장한 글을 한국어 상수와 바로 견주지 않는다. */
export const isText = (stored: string, korean: string): boolean => stored === korean || TRANSLATED.some((locale) => stored === localize(locale, korean));

/** 화면에 보이는 서버 글의 자리. 여기에 없는 자리(`value`·`name`·`number`·`question` 등)는 사용자가 확인하는 값이라 옮기지 않는다. */
const SHOWN = new Set(['statusText', 'outcome', 'declinedText', 'currentLabel', 'resultText', 'resultLabel', 'resultNote', 'approveLabel', 'rejectLabel', 'buttonLabel', 'doneText', 'note', 'warning', 'scopeText', 'reason', 'message', 'text', 'title', 'body', 'description', 'redialBlocked', 'shareHint', 'summary', 'myAnswer', 'unconfirmedText', 'notice']);
/** `label` 은 이 목록의 항목일 때만 옮긴다. 다른 자리의 `label` 은 연락처 이름일 수 있다. */
const LABELLED = new Set(['rows', 'options', 'steps', 'sections', 'receipts']);
/** 사용자·모델이 지었을 수도 있는 자리. 짧은 글은 표의 낱말과 우연히 같을 수 있어 옮기지 않는다. */
const AUTHORED = new Set(['title', 'body']);
/** 서버가 붙이는 짧은 제목. [AUTHORED] 자리에서도 옮긴다. */
const SERVER_TITLES = new Set(['전화 걸기', '전화 대행', '연습 전화', '📄 문서 정리', '🔎 웹 조사']);
/** 빈칸이 있는 서버 제목은 끝말로 알아본다. */
const isServerTitle = (text: string): boolean => SERVER_TITLES.has(text) || text.endsWith(' MCP 권한 허락');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CARD_TIME = '(오전|오후) (\\d{1,2})시(?: (\\d{1,2})분)?';
const CARD_WHEN = new RegExp(`(\\d{1,2})월 (\\d{1,2})일 \\(([${WEEKDAYS}])\\)(?: ${CARD_TIME})?|${CARD_TIME}`, 'g');
/** 전화 확인 카드에서 조건을 적는 줄. */
const CARD_TERM_ROWS = new Set(['확정해도 되는 것', '지금 예약', '취소할 예약']);

type CardForm = {
  time: (pm: boolean, h: string, m: string | undefined) => string;
  date: (month: number, day: string, weekday: number) => string;
  between: string;
  underName: string;
  nameFor: string;
};
const clock = (h: string, m: string | undefined) => `${h}:${(m ?? '').padStart(2, '0')}`;
/** 튀르키예어는 24시간 표기를 쓴다. */
const hour24 = (pm: boolean, h: string) => String((Number(h) % 12) + (pm ? 12 : 0)).padStart(2, '0');
const TR_MONTHS = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];

const CARD_FORMS: Record<Translated, CardForm> = {
  en: { time: (pm, h, m) => `${clock(h, m)} ${pm ? 'PM' : 'AM'}`, date: (month, day, w) => `${WEEKDAY_NAMES.en[w]}, ${MONTHS[month - 1]} ${day}`, between: ', ', underName: 'Under the name $1', nameFor: 'Name for $1' },
  ja: { time: (pm, h, m) => `${pm ? '午後' : '午前'}${h}時${m ? `${m}分` : ''}`, date: (month, day, w) => `${month}月${day}日（${WEEKDAY_NAMES.ja[w]}）`, between: ' ', underName: '$1の名前で', nameFor: '$1の名前' },
  'zh-Hant': { time: (pm, h, m) => `${pm ? '下午' : '上午'}${h}點${m ? `${m}分` : ''}`, date: (month, day, w) => `${month}月${day}日（${WEEKDAY_NAMES['zh-Hant'][w]}）`, between: ' ', underName: '以$1的名義', nameFor: '$1的姓名' },
  tr: { time: (pm, h, m) => clock(hour24(pm, h), m), date: (month, day, w) => `${day} ${TR_MONTHS[month - 1]} ${WEEKDAY_NAMES.tr[w]}`, between: ' ', underName: '$1 adına', nameFor: '$1 için ad' },
};

/** 카드 안의 날짜·시각은 말마다 한 가지 꼴(en `Sat, Jan 2, 6:00 PM`)이다. 이름은 한글이어도 「이름으로」를 옮긴다. */
function cardTerms(locale: Translated, text: string): string {
  const form = CARD_FORMS[locale];
  const time = (half: string, h: string, m: string | undefined) => form.time(half === '오후', h, m);
  return text
    .replace(CARD_WHEN, (_, month?: string, day?: string, weekday?: string, half?: string, h?: string, m?: string, onlyHalf?: string, onlyH?: string, onlyM?: string) => {
      if (!month) return time(onlyHalf!, onlyH!, onlyM);
      const date = form.date(Number(month), day!, WEEKDAYS.indexOf(weekday!));
      return half ? `${date}${form.between}${time(half, h!, m)}` : date;
    })
    .split(' · ')
    .map((part) => part.replace(/^(.+) 이름으로$/, form.underName).replace(/^(.+) 이름$/, form.nameFor))
    .join(' · ');
}

/**
 * 객체·배열에서 [SHOWN] 자리의 글만 옮긴다. 글 하나를 주면 그 글을 옮긴다.
 * [keepShort] 면 [AUTHORED] 자리의 짧은 글은 그대로 둔다(저장해 둔 카드).
 */
export function localizeDeep<T>(locale: Locale, value: T, keepShort = false): T {
  if (locale === 'ko') return value;
  const walk = (v: unknown, key: string | null, list: string | null): unknown => {
    if (typeof v === 'string') {
      const shown = key === null || SHOWN.has(key) || (key === 'label' && list !== null);
      return !shown || (keepShort && key !== null && AUTHORED.has(key) && hangulCount(v) < SHORT && !isServerTitle(v)) ? v : localize(locale, v);
    }
    if (Array.isArray(v)) return v.map((item) => walk(item, key, key !== null && LABELLED.has(key) ? key : list));
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      // 서버가 「 · 」로 이어 만든 줄의 값(`ours`)은 마디마다 옮긴다.
      const ours = list === 'rows' && (v as { ours?: unknown }).ours === true;
      const value = (item: unknown) => {
        const text = CARD_TERM_ROWS.has((v as { label?: string }).label ?? '') ? cardTerms(locale, String(item)) : String(item);
        const joined = text.split(' · ').map((part) => localize(locale, part)).join(' · ');
        // 「용건」 줄의 첫 낱말은 문장의 첫머리다.
        return (v as { label?: string }).label === '용건' ? joined.charAt(0).toUpperCase() + joined.slice(1) : joined;
      };
      return Object.fromEntries(Object.entries(v).map(([k, item]) => [k, ours && k === 'value' ? value(item) : walk(item, k, list)]));
    }
    return v;
  };
  return walk(value, null, null) as T;
}

/** 카드의 `card.patch` 연산: 자리는 경로의 마지막 이름이다. */
export function localizeOp<T extends { path: string; value?: unknown }>(locale: Locale, op: T): T {
  if (locale === 'ko' || !('value' in op)) return op;
  const parts = op.path.split('/').slice(1);
  const key = parts.reverse().find((part) => !/^(\d+|-)$/.test(part)) ?? '';
  const list = parts.find((part) => LABELLED.has(part));
  // 목록에 하나를 더하는 연산(`/steps/-`)은 목록의 항목으로 보고 옮긴다.
  if (list === key && !Array.isArray(op.value)) return { ...op, value: (localizeDeep(locale, { [key]: [op.value] }, true) as Record<string, unknown[]>)[key]![0] };
  const wrapped = localizeDeep(locale, list && list !== key ? { [list]: [{ [key]: op.value }] } : { [key]: op.value }, true) as Record<string, unknown>;
  return { ...op, value: list && list !== key ? (wrapped[list] as Array<Record<string, unknown>>)[0]![key] : wrapped[key] };
}

/** 번들의 글 값: `{{ 식 }}` 은 빈칸으로 두고 옮긴 뒤 되돌린다. */
function localizeTemplate(locale: Locale, text: string): string {
  const expressions: string[] = [];
  const key = text.replace(/\{\{[\s\S]*?\}\}/g, (e) => `{${expressions.push(e.replace(/'([^'\\]*)'/g, (_, s: string) => `'${localize(locale, s)}'`)) - 1}}`);
  return fill(localize(locale, key), new Map(expressions.map((e, i) => [i, e])));
}

function localizeValue(locale: Locale, value: unknown): unknown {
  if (typeof value === 'string') return localizeTemplate(locale, value);
  if (Array.isArray(value)) return value.map((v) => localizeValue(locale, v));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, LITERAL_KEYS.has(k) ? v : localizeValue(locale, v)]));
  return value;
}

export function localizeBundle(locale: Locale, bundle: Bundle): Bundle {
  return locale === 'ko' ? bundle : { ...bundle, root: localizeValue(locale, bundle.root) as BundleNode };
}
