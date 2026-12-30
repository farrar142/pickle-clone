import type { Bundle, BundleNode } from './bundle.js';
import { LITERAL_KEYS } from './bundle.js';
import { CATALOG } from './i18nCatalog.js';

/** 서버가 만드는 글의 언어(명세 16 §10). 글은 한국어로 만들고 나가는 경계에서 옮긴다. */
export type Locale = 'ko' | 'en' | 'ja';

/** `Accept-Language` 의 앞 언어. 모르면 한국어. */
export function localeOf(header: string | null | undefined): Locale {
  const first = header?.trim().slice(0, 2).toLowerCase();
  return first === 'en' || first === 'ja' ? first : 'ko';
}

const HANGUL = /[가-힣]/;
const SLOT = /\{(\d+)\}/g;
/** 틀의 한글이 이보다 적으면 빈칸에 한국어가 남는 맞춤은 버린다(사용자가 쓴 글에 잘못 맞지 않게). */
const SHORT = 5;
/** 서버가 틀의 빈칸에 넣는 짧은 낱말. 그 밖의 짧은 값은 이름일 수 있어 옮기지 않는다. */
const SLOT_WORDS = new Set(['주문', '구매', '결제', '예약', '신청', '가게의 ']);
const hangulCount = (text: string): number => [...text].filter((c) => HANGUL.test(c)).length;

const WEEKDAYS = '일월화수목금토';
const WEEKDAY_NAMES = { en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], ja: ['日', '月', '火', '水', '木', '金', '土'] } as const;

type Pair = { en: string; ja: string };
type Pattern = Pair & { parts: string[]; regex: RegExp; slots: number[]; weekdays: number[]; weight: number; short: boolean };

const exact = new Map<string, Pair>();
const patterns: Pattern[] = [];

for (const [ko, en, ja] of CATALOG) {
  if (!ko.match(SLOT)) {
    exact.set(ko, { en, ja });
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
  patterns.push({ parts: ko.split(SLOT).filter((part, i) => i % 2 === 0 && part), weekdays, en, ja, regex: new RegExp(`^${source}$`), slots, weight: literal.length, short: [...literal].filter((c) => HANGUL.test(c)).length < SHORT });
}
patterns.sort((a, b) => b.weight - a.weight);

/** 빈칸에 긴 글이 들어갈 몫까지 넉넉히 잡는다. 이보다 긴 글은 틀에 맞추지 않는다(빈칸이 여럿인 틀은 긴 글에서 느리다). */
const LONGEST = Math.max(1000, 4 * Math.max(...CATALOG.map(([ko]) => ko.length)));

const fill = (text: string, args: ReadonlyMap<number, string>): string => text.replace(SLOT, (all, n: string) => args.get(Number(n)) ?? all);

function one(locale: 'en' | 'ja', text: string): string | null {
  const found = exact.get(text);
  if (found) return found[locale];
  if (text.length > LONGEST) return null;
  for (const p of patterns) {
    if (!p.parts.every((part) => text.includes(part))) continue;
    const m = p.regex.exec(text);
    if (!m) continue;
    const day = (slot: number, v: string) => (p.weekdays.includes(slot) && v.length === 1 && WEEKDAYS.includes(v) ? WEEKDAY_NAMES[locale][WEEKDAYS.indexOf(v)] : undefined);
    const args = new Map(p.slots.map((slot, i) => [slot, day(slot, m[i + 1]!) ?? (hangulCount(m[i + 1]!) < SHORT && !SLOT_WORDS.has(m[i + 1]!) ? m[i + 1]! : (exact.get(m[i + 1]!)?.[locale] ?? m[i + 1]!))]));
    if (p.short && [...args.values()].some((v, i) => HANGUL.test(m[i + 1]!) && day(p.slots[i]!, m[i + 1]!) === undefined)) continue;
    return fill(p[locale], args);
  }
  return null;
}

/** 표에 없는 글(사용자·모델이 쓴 글)은 그대로 둔다. */
export function localize(locale: Locale, text: string): string {
  // 표의 원문은 모두 한글이 있다.
  if (locale === 'ko' || !HANGUL.test(text)) return text;
  const whole = one(locale, text);
  if (whole !== null) return whole;
  return text.includes('\n') ? text.split('\n').map((line) => one(locale, line) ?? line).join('\n') : text;
}

/** 서버가 만든 글인지 본다. 말풍선은 옮겨 저장하므로 저장한 글을 한국어 상수와 바로 견주지 않는다. */
export const isText = (stored: string, korean: string): boolean => stored === korean || stored === localize('en', korean) || stored === localize('ja', korean);

/** 화면에 보이는 서버 글의 자리. 여기에 없는 자리(`value`·`name`·`number`·`question` 등)는 사용자가 확인하는 값이라 옮기지 않는다. */
const SHOWN = new Set(['statusText', 'outcome', 'declinedText', 'currentLabel', 'resultText', 'resultLabel', 'resultNote', 'approveLabel', 'rejectLabel', 'buttonLabel', 'doneText', 'note', 'warning', 'scopeText', 'reason', 'message', 'text', 'title', 'body', 'description', 'redialBlocked']);
/** `label` 은 이 목록의 항목일 때만 옮긴다. 다른 자리의 `label` 은 연락처 이름일 수 있다. */
const LABELLED = new Set(['rows', 'options', 'steps', 'sections', 'receipts']);
/** 사용자·모델이 지었을 수도 있는 자리. 짧은 글은 표의 낱말과 우연히 같을 수 있어 옮기지 않는다. */
const AUTHORED = new Set(['title', 'body']);

/**
 * 객체·배열에서 [SHOWN] 자리의 글만 옮긴다. 글 하나를 주면 그 글을 옮긴다.
 * [keepShort] 면 [AUTHORED] 자리의 짧은 글은 그대로 둔다(저장해 둔 카드).
 */
export function localizeDeep<T>(locale: Locale, value: T, keepShort = false): T {
  if (locale === 'ko') return value;
  const walk = (v: unknown, key: string | null, list: string | null): unknown => {
    if (typeof v === 'string') {
      const shown = key === null || SHOWN.has(key) || (key === 'label' && list !== null);
      return !shown || (keepShort && key !== null && AUTHORED.has(key) && hangulCount(v) < SHORT) ? v : localize(locale, v);
    }
    if (Array.isArray(v)) return v.map((item) => walk(item, key, key !== null && LABELLED.has(key) ? key : list));
    if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
      return Object.fromEntries(Object.entries(v).map(([k, item]) => [k, walk(item, k, list)]));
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
