// 만들 문서의 `content`(명세 18 §3). 모양과 한도를 여기서 본다. 모델이 쓴 코드는 실행하지 않는다.
import { ExtractFailure } from '../error.js';

export const FORMATS = ['pptx', 'docx', 'xlsx', 'pdf', 'hwpx'] as const;
export type Format = (typeof FORMATS)[number];

export const MAKE_LIMITS = { chars: 100_000, slides: 30, sheets: 10, cells: 50_000, columns: 20, cellChars: 32_767, bytes: 20 * 1024 * 1024 };

export type Cell = string | number;
export interface Table {
  header?: Cell[];
  rows: Cell[][];
}
export type Block =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'bullets'; items: string[] }
  | ({ type: 'table' } & Table);
export interface Slide {
  title: string;
  text?: string;
  bullets?: string[];
  table?: Table;
}
export interface Sheet {
  name: string;
  rows: Cell[][];
}

export type Lang = 'ko' | 'en' | 'ja' | 'zh-Hant' | 'tr';

export type MakeRequest = { title: string; lang: Lang } & (
  | { format: 'docx' | 'pdf' | 'hwpx'; blocks: Block[] }
  | { format: 'pptx'; slides: Slide[] }
  | { format: 'xlsx'; sheets: Sheet[] }
);

const bad = (): never => {
  throw new ExtractFailure('unsupported');
};
const big = (): never => {
  throw new ExtractFailure('too_big');
};

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : bad());
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : bad());

/** XML 에 못 넣는 글자(제어 문자, 짝 없는 대리 부호)는 뺀다. 줄바꿈은 `\n` 하나로. */
// eslint-disable-next-line no-control-regex
const clean = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F￾￿]|\p{Surrogate}/gu, '');

export function parseRequest(bytes: Uint8Array): MakeRequest {
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    bad();
  }
  const body = record(raw);
  const format = FORMATS.find((f) => f === body.format) ?? bad();
  const lang = (['en', 'ja', 'zh-Hant', 'tr'] as const).find((l) => l === body.lang) ?? 'ko';
  const content = record(body.content);

  let chars = 0;
  let cells = 0;
  const text = (v: unknown): string => {
    if (typeof v !== 'string') return bad();
    const out = clean(v);
    chars += out.length;
    return chars > MAKE_LIMITS.chars ? big() : out;
  };
  const cell = (v: unknown): Cell => {
    cells += 1;
    if (cells > MAKE_LIMITS.cells) return big();
    if (v === null || v === undefined) return '';
    if (typeof v === 'number' && Number.isFinite(v)) {
      chars += String(v).length;
      return chars > MAKE_LIMITS.chars ? big() : v;
    }
    const out = text(v);
    return out.length > MAKE_LIMITS.cellChars ? big() : out;
  };
  const row = (v: unknown): Cell[] => {
    const out = list(v);
    return out.length > MAKE_LIMITS.columns ? big() : out.map(cell);
  };
  const table = (v: Record<string, unknown>): Table => {
    const header = v.header === undefined ? undefined : row(v.header);
    const rows = list(v.rows).map(row);
    if (!header?.length && !rows.some((r) => r.length)) return bad();
    return { ...(header?.length ? { header } : {}), rows };
  };
  const block = (v: unknown): Block => {
    const b = record(v);
    switch (b.type) {
      case 'heading':
        return { type: 'heading', level: b.level === 2 || b.level === 3 ? b.level : 1, text: text(b.text) };
      case 'paragraph':
        return { type: 'paragraph', text: text(b.text) };
      case 'bullets':
        return { type: 'bullets', items: list(b.items).map(text) };
      case 'table':
        return { type: 'table', ...table(b) };
      default:
        return bad();
    }
  };
  const slide = (v: unknown): Slide => {
    const s = record(v);
    return {
      title: text(s.title ?? ''),
      ...(s.text === undefined ? {} : { text: text(s.text) }),
      ...(s.bullets === undefined ? {} : { bullets: list(s.bullets).map(text) }),
      ...(s.table === undefined ? {} : { table: table(record(s.table)) }),
    };
  };
  const sheet = (v: unknown): Sheet => {
    const s = record(v);
    return { name: text(s.name ?? ''), rows: list(s.rows).map(row) };
  };
  const some = <T>(v: unknown, max: number, each: (v: unknown) => T): T[] => {
    const out = list(v);
    if (!out.length) return bad();
    return out.length > max ? big() : out.map(each);
  };

  const title = text(body.title ?? '').replace(/\n/g, ' ');
  if (format === 'pptx') return { format, lang, title, slides: some(content.slides, MAKE_LIMITS.slides, slide) };
  if (format === 'xlsx') return { format, lang, title, sheets: some(content.sheets, MAKE_LIMITS.sheets, sheet) };
  return { format, lang, title, blocks: some(content.blocks, MAKE_LIMITS.chars, block) };
}
