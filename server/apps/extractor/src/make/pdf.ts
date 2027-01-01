import PDFDocument from 'pdfkit';
import { ExtractFailure } from '../error.js';
import type { Block, Cell, Lang, Table } from './content.js';
import { columnWidths } from './measure.js';

const FONT_DIR = '/usr/share/fonts/opentype/noto';
const MARGIN = 56;
const PAD = 5;

type Doc = InstanceType<typeof PDFDocument>;

/** 화면 언어의 글꼴. 세 벌 모두 한글·가나·한자를 담고, 한자의 자형이 다르다. */
export const fontName = (lang: Lang, weight: 'Regular' | 'Bold') => `NotoSansCJK${lang === 'ja' ? 'jp' : lang === 'zh-Hant' ? 'tc' : 'kr'}-${weight}`;

export async function makePdf(title: string, blocks: Block[], lang: Lang): Promise<Uint8Array> {
  const doc = new PDFDocument({ size: 'A4', margin: MARGIN, info: { Title: title }, lang: { ko: 'ko-KR', en: 'en-US', ja: 'ja-JP', 'zh-Hant': 'zh-TW', tr: 'tr-TR' }[lang] });
  const chunks: Buffer[] = [];
  const done = new Promise<void>((resolve, reject) => {
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', resolve);
    doc.on('error', reject);
  });
  for (const weight of ['Regular', 'Bold'] as const) doc.registerFont(weight, `${FONT_DIR}/NotoSansCJK-${weight}.ttc`, fontName(lang, weight));
  doc.font('Regular');
  // 글꼴에 없는 글자(그림 문자)는 빈 칸으로 찍히므로 뺀다.
  const glyphs = (doc as unknown as { _font: { font: { hasGlyphForCodePoint(code: number): boolean } } })._font.font;
  const show = (text: string) => [...text.replace(/\t/g, '    ')].filter((c) => c === '\n' || glyphs.hasGlyphForCodePoint(c.codePointAt(0)!)).join('');

  const width = doc.page.width - MARGIN * 2;
  const bottom = () => doc.page.height - MARGIN;
  const write = (text: string, size: number, weight: 'Regular' | 'Bold', after: number) => {
    doc.font(weight).fontSize(size).text(show(text), MARGIN, doc.y, { width, lineGap: 2 });
    doc.y += after;
  };

  if (title) write(title, 20, 'Bold', 14);
  for (const block of blocks) {
    switch (block.type) {
      case 'heading': {
        const size = { 1: 16, 2: 14, 3: 12 }[block.level];
        // 쪽 끝에 제목만 남기지 않는다.
        if (doc.y + size * 5 > bottom()) doc.addPage();
        else doc.y += 6;
        write(block.text, size, 'Bold', 6);
        break;
      }
      case 'paragraph':
        write(block.text, 11, 'Regular', 8);
        break;
      case 'bullets':
        for (const item of block.items) {
          doc.font('Regular').fontSize(11);
          if (doc.y + doc.currentLineHeight() > bottom()) doc.addPage();
          const y = doc.y;
          doc.text('•', MARGIN + 4, y, { lineBreak: false });
          doc.text(show(item), MARGIN + 18, y, { width: width - 18, lineGap: 2 });
          doc.y += 2;
        }
        doc.y += 6;
        break;
      case 'table':
        drawTable(doc, block, show, width);
        doc.y += 10;
        break;
    }
  }
  doc.end();
  await done;
  return new Uint8Array(Buffer.concat(chunks));
}

/** 줄 단위로 쪽을 넘기고 머리 줄을 다시 그린다. 한 쪽보다 큰 줄은 잘라서 잇는다. */
function drawTable(doc: Doc, { header, rows }: Table, show: (text: string) => string, width: number) {
  const size = Math.max(...[header ?? [], ...rows].map((r) => r.length)) > 8 ? 8 : 10;
  const widths = columnWidths([...(header ? [header] : []), ...rows], width, 36);
  const texts = (row: Cell[]) => widths.map((_, i) => show(String(row[i] ?? '')));
  const use = (bold: boolean) => doc.font(bold ? 'Bold' : 'Regular').fontSize(size);
  const height = (cells: string[], bold: boolean) => {
    use(bold);
    return Math.max(doc.currentLineHeight(), ...cells.map((t, i) => doc.heightOfString(t, { width: widths[i]! - PAD * 2 }))) + PAD * 2;
  };
  const draw = (cells: string[], bold: boolean) => {
    const h = height(cells, bold);
    const y = doc.y;
    let x = MARGIN;
    for (const [i, w] of widths.entries()) {
      if (bold) doc.rect(x, y, w, h).fillAndStroke('#e8eef4', '#999999');
      else doc.rect(x, y, w, h).stroke('#999999');
      doc.fillColor('#000000');
      use(bold).text(cells[i]!, x + PAD, y + PAD, { width: w - PAD * 2 });
      x += w;
    }
    doc.x = MARGIN;
    doc.y = y + h;
  };
  const head = header ? texts(header) : undefined;
  const headHeight = head ? height(head, true) : 0;
  const room = doc.page.height - MARGIN * 2 - headHeight - PAD * 2;
  if (room < 40) throw new ExtractFailure('too_big');
  const newPage = () => {
    doc.addPage();
    if (head) draw(head, true);
  };
  const body = rows.flatMap((row) => {
    const cells = texts(row);
    if (height(cells, false) - PAD * 2 <= room) return [cells];
    // 칸마다 한 쪽에 드는 만큼씩 자른다.
    const parts = cells.map((text, i) => split(text, (t) => doc.heightOfString(t, { width: widths[i]! - PAD * 2 }) <= room));
    return Array.from({ length: Math.max(...parts.map((p) => p.length)) }, (_, n) => parts.map((p) => p[n] ?? ''));
  });
  const first = body[0];
  if (head) {
    // 머리 줄만 쪽 끝에 남기지 않는다.
    if (doc.y + headHeight + (first ? height(first, false) : 0) > doc.page.height - MARGIN) doc.addPage();
    draw(head, true);
  }
  for (const cells of body) {
    if (doc.y + height(cells, false) > doc.page.height - MARGIN) newPage();
    draw(cells, false);
  }
}

/** `fits` 를 지키는 가장 긴 앞부분씩. */
function split(text: string, fits: (part: string) => boolean): string[] {
  const out: string[] = [];
  let rest = [...text];
  while (rest.length) {
    let low = 1;
    let high = Math.min(rest.length, 4000);
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (fits(rest.slice(0, mid).join(''))) low = mid;
      else high = mid - 1;
    }
    out.push(rest.slice(0, low).join(''));
    rest = rest.slice(low);
  }
  return out;
}
