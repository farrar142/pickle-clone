// 슬라이드의 글은 넘치지 않게 여기서 나눈다: PowerPoint 의 「맞춤」은 열어서 고치기 전에는 적용되지 않는다.
import PptxGenJS from 'pptxgenjs';
import { ExtractFailure } from '../error.js';
import { MAKE_LIMITS, type Cell, type Lang, type Slide, type Table } from './content.js';
import { EAST_ASIA_FONT } from './docx.js';
import { columnWidths, wrap } from './measure.js';

// 타입 선언이 CJS 모양이라 NodeNext 에서는 기본 내보내기가 생성자로 보이지 않는다(실행 값은 생성자다).
const Pptx = PptxGenJS as unknown as typeof PptxGenJS.default;

/** 16:9 (10 × 5.625 인치) 의 본문 자리. */
const BODY = { x: 0.5, y: 1.35, w: 9, h: 3.95 };
const PT = 72;
const LINE = 1.3;
const SIZES = [20, 18, 16, 14];
const PAGE_SIZE = 16;
const TABLE_SIZE = 12;

interface Item {
  text: string;
  bullet: boolean;
}

export interface Page {
  title: string;
  items: Item[];
  size: number;
  table?: Table & { widths: number[]; size: number };
  /** 첫 장인 제목 장. */
  cover?: true;
}

// 글상자 안쪽 여백과 글머리표 자리를 뺀다. 어림이 틀릴 몫으로 8% 를 남긴다.
const emPerLine = (widthInches: number, size: number, bullet: boolean) => ((widthInches * PT - 16 - (bullet ? 22 : 0)) / size) * 0.92;

const linesOf = (item: Item, size: number) => wrap(item.text, emPerLine(BODY.w, size, item.bullet));
const itemHeight = (lines: number, size: number) => lines * size * LINE + 4;
const textHeight = (items: Item[], size: number) => items.reduce((sum, i) => sum + itemHeight(linesOf(i, size).length, size), 0);

/** 한 장에 담기지 않는 글을 장마다 나눈다. 긴 항목은 줄에서 자른다. */
function textPages(items: Item[], size: number): Item[][] {
  const room = BODY.h * PT;
  const most = Math.floor((room - 4) / (size * LINE));
  const pages: Item[][] = [[]];
  let used = 0;
  for (const item of items) {
    const lines = linesOf(item, size);
    for (let at = 0; at < lines.length; at += most) {
      const part = lines.slice(at, at + most);
      const height = itemHeight(part.length, size);
      if (used + height > room && used > 0) {
        pages.push([]);
        used = 0;
      }
      pages.at(-1)!.push({ text: lines.length > most ? part.join('\n') : item.text, bullet: item.bullet && at === 0 });
      used += height;
    }
  }
  return pages;
}

const rowHeight = (row: Cell[], widths: number[], size: number) =>
  Math.max(1, ...widths.map((w, i) => wrap(String(row[i] ?? ''), emPerLine(w, size, false)).length)) * size * LINE + 9;

/** 머리 줄을 장마다 다시 놓는다. 한 장보다 큰 줄은 여러 줄로 자른다. */
function tablePages(table: Table): Array<NonNullable<Page['table']>> {
  const all = [...(table.header ? [table.header] : []), ...table.rows];
  const widths = columnWidths(all, BODY.w, 0.6);
  const size = widths.length > 6 ? 10 : TABLE_SIZE;
  const head = table.header ? rowHeight(table.header, widths, size) : 0;
  const room = BODY.h * PT - head;
  const most = Math.floor((room - 9) / (size * LINE));
  if (most < 1) throw new ExtractFailure('too_big');
  const rows = table.rows.flatMap((row) => {
    const cells = widths.map((w, i) => wrap(String(row[i] ?? ''), emPerLine(w, size, false)));
    const lines = Math.max(...cells.map((c) => c.length));
    if (lines <= most) return [row];
    return Array.from({ length: Math.ceil(lines / most) }, (_, part) => cells.map((c) => c.slice(part * most, (part + 1) * most).join('\n')));
  });
  const pages: Array<NonNullable<Page['table']>> = [];
  let used = Infinity;
  for (const row of rows) {
    const height = rowHeight(row, widths, size);
    if (used + height > room) {
      pages.push({ ...(table.header ? { header: table.header } : {}), rows: [], widths, size });
      used = 0;
    }
    pages.at(-1)!.rows.push(row);
    used += height;
  }
  return pages.length ? pages : [{ ...table, widths, size }];
}

/** 제목 장의 부제 크기와 자리 높이(인치). */
const SUBTITLE = { size: 18, h: 1 };
/** 띠 색. */
const BAND = '2F5D8A';

/** 첫 장은 제목 장이다. 첫 슬라이드가 제목과 짧은 글뿐이면 그것을 쓰고, 아니면 문서 제목으로 한 장을 앞에 둔다(30장이 찼으면 두지 않는다). */
function withCover(pages: Page[], first: Slide | undefined, title: string): Page[] {
  const head = pages[0];
  const opens = first && !first.bullets?.length && !first.table && head && textHeight(head.items, SUBTITLE.size) <= SUBTITLE.h * PT;
  if (opens) return [{ ...head, size: SUBTITLE.size, cover: true }, ...pages.slice(1)];
  return title && pages.length < MAKE_LIMITS.slides ? [{ title, items: [], size: SUBTITLE.size, cover: true }, ...pages] : pages;
}

export function layout(slides: Slide[], title = ''): Page[] {
  const pages = slides.flatMap((s): Page[] => {
    const items: Item[] = [...(s.text ? s.text.split('\n').filter(Boolean).map((text) => ({ text, bullet: false })) : []), ...(s.bullets ?? []).map((text) => ({ text, bullet: true }))];
    const fits = SIZES.find((size) => textHeight(items, size) <= BODY.h * PT);
    const size = fits ?? PAGE_SIZE;
    const texts = items.length ? (fits ? [items] : textPages(items, size)) : [];
    const out: Page[] = texts.map((page) => ({ title: s.title, items: page, size }));
    if (s.table) {
      const [first, ...rest] = tablePages(s.table);
      const last = out.at(-1);
      // 짧은 글과 짧은 표는 한 장에 둔다.
      const rows = first ? [...(first.header ? [first.header] : []), ...first.rows] : [];
      const tableHeight = first ? rows.reduce((sum, row) => sum + rowHeight(row, first.widths, first.size), 0) : 0;
      if (first && last && rest.length === 0 && textHeight(last.items, last.size) + tableHeight + 8 <= BODY.h * PT) last.table = first;
      else if (first) out.push({ title: s.title, items: [], size, table: first });
      out.push(...rest.map((table) => ({ title: s.title, items: [], size, table })));
    }
    return out.length ? out : [{ title: s.title, items: [], size }];
  });
  if (pages.length > MAKE_LIMITS.slides) throw new ExtractFailure('too_big');
  return withCover(pages, slides[0], title);
}

/** 제목 상자에 두 줄까지 드는 크기. */
const fitTitle = (title: string, width: number, sizes: number[]) => sizes.find((size) => wrap(title, emPerLine(width, size, false)).length <= 2) ?? sizes.at(-1)!;

export async function makePptx(title: string, slides: Slide[], lang: Lang): Promise<Uint8Array> {
  const { font, tag } = EAST_ASIA_FONT[lang];
  const pptx = new Pptx();
  pptx.layout = 'LAYOUT_16x9';
  pptx.title = title;
  pptx.theme = { headFontFace: font, bodyFontFace: font };
  const base = { fontFace: font, lang: tag, color: '222222' };
  for (const page of layout(slides, title)) {
    const slide = pptx.addSlide();
    const cover = page.cover || (!page.items.length && !page.table);
    slide.addShape(pptx.ShapeType.rect, { x: 0, y: cover ? 1.4 : 0, w: 10, h: cover ? 2.8 : 1.25, fill: { color: BAND } });
    if (page.title) {
      slide.addText(page.title, {
        ...base,
        ...(cover ? { x: 0.6, y: 1.5, w: 8.8, h: 2.6, align: 'center', fontSize: fitTitle(page.title, 8.8, [36, 30, 24, 18]) } : { x: 0.5, y: 0.12, w: 9, h: 1, fontSize: fitTitle(page.title, 9, [28, 24, 20, 16, 14]) }),
        color: 'FFFFFF',
        bold: true,
        valign: 'middle',
      });
    }
    if (cover) {
      if (page.items.length) slide.addText(page.items.map((item) => ({ text: item.text, options: { breakLine: true } })), { ...base, x: 0.6, y: 4.35, w: 8.8, h: SUBTITLE.h, align: 'center', valign: 'top', fontSize: page.size });
      continue;
    }
    const textH = page.table && page.items.length ? textHeight(page.items, page.size) / PT + 0.1 : BODY.h;
    if (page.items.length) {
      slide.addText(
        page.items.map((item) => ({ text: item.text, options: { bullet: item.bullet ? { indent: 18 } : false, breakLine: true } })),
        { ...base, ...BODY, h: textH, fontSize: page.size, valign: 'top', paraSpaceAfter: 4 },
      );
    }
    if (page.table) {
      const { header, rows, widths, size } = page.table;
      const toRow = (row: Cell[], head: boolean) => widths.map((_, i) => ({ text: String(row[i] ?? ''), options: head ? { bold: true, fill: { color: 'E8EEF4' } } : {} }));
      slide.addTable([...(header ? [toRow(header, true)] : []), ...rows.map((r) => toRow(r, false))], {
        ...base,
        x: BODY.x,
        y: page.items.length ? BODY.y + textH : BODY.y,
        w: BODY.w,
        colW: widths,
        fontSize: size,
        valign: 'top',
        border: { type: 'solid', pt: 0.5, color: 'A0A0A0' },
      });
    }
  }
  return new Uint8Array((await pptx.write({ outputType: 'nodebuffer' })) as Buffer);
}
