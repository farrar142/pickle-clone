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

const WEEKDAYS = '일월화수목금토';
const WEEKDAY_NAMES = { en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], ja: ['日', '月', '火', '水', '木', '金', '土'] } as const;

type Pair = { en: string; ja: string };
type Pattern = Pair & { regex: RegExp; slots: number[]; weekdays: number[]; weight: number; short: boolean };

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
  patterns.push({ weekdays, en, ja, regex: new RegExp(`^${source}$`), slots, weight: literal.length, short: [...literal].filter((c) => HANGUL.test(c)).length < SHORT });
}
patterns.sort((a, b) => b.weight - a.weight);

const fill = (text: string, args: ReadonlyMap<number, string>): string => text.replace(SLOT, (all, n: string) => args.get(Number(n)) ?? all);

function one(locale: 'en' | 'ja', text: string): string | null {
  const found = exact.get(text);
  if (found) return found[locale];
  for (const p of patterns) {
    const m = p.regex.exec(text);
    if (!m) continue;
    const day = (slot: number, v: string) => (p.weekdays.includes(slot) && v.length === 1 && WEEKDAYS.includes(v) ? WEEKDAY_NAMES[locale][WEEKDAYS.indexOf(v)] : undefined);
    const args = new Map(p.slots.map((slot, i) => [slot, day(slot, m[i + 1]!) ?? exact.get(m[i + 1]!)?.[locale] ?? m[i + 1]!]));
    if (p.short && [...args.values()].some((v, i) => HANGUL.test(m[i + 1]!) && day(p.slots[i]!, m[i + 1]!) === undefined)) continue;
    return fill(p[locale], args);
  }
  return null;
}

/** 표에 없는 글(사용자·모델이 쓴 글)은 그대로 둔다. */
export function localize(locale: Locale, text: string): string {
  if (locale === 'ko' || !text) return text;
  const whole = one(locale, text);
  if (whole !== null) return whole;
  return text.includes('\n') ? text.split('\n').map((line) => one(locale, line) ?? line).join('\n') : text;
}

/** 객체·배열 안의 글을 모두 옮긴다. */
export function localizeDeep<T>(locale: Locale, value: T): T {
  if (locale === 'ko') return value;
  if (typeof value === 'string') return localize(locale, value) as T;
  if (Array.isArray(value)) return value.map((v) => localizeDeep(locale, v)) as T;
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, localizeDeep(locale, v)])) as T;
  }
  return value;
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
