import { Document, HeadingLevel, Packer, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'docx';
import type { Block, Lang, Table as TableData } from './content.js';
import { columnWidths } from './measure.js';

/** A4 에 여백 2.54cm 를 뺀 본문 폭(twip). */
const WIDTH = 9026;

export const EAST_ASIA_FONT: Record<Lang, { font: string; tag: string }> = {
  ko: { font: 'Malgun Gothic', tag: 'ko-KR' },
  ja: { font: 'Yu Gothic', tag: 'ja-JP' },
  en: { font: 'Malgun Gothic', tag: 'ko-KR' },
  'zh-Hant': { font: 'Microsoft JhengHei', tag: 'zh-TW' },
  tr: { font: 'Malgun Gothic', tag: 'tr-TR' },
};

/** 줄바꿈이 있는 글은 한 문단 안의 줄바꿈으로. */
const runs = (text: string, bold = false) => text.split('\n').map((line, i) => new TextRun({ text: line, bold, ...(i ? { break: 1 } : {}) }));

function table({ header, rows }: TableData): Table {
  const all = [...(header ? [header] : []), ...rows];
  const widths = columnWidths(all, WIDTH, 700).map(Math.floor);
  return new Table({
    width: { size: widths.reduce((a, b) => a + b, 0), type: WidthType.DXA },
    columnWidths: widths,
    rows: all.map((row, at) => {
      const head = at === 0 && header !== undefined;
      return new TableRow({
        tableHeader: head,
        children: widths.map(
          (size, i) =>
            new TableCell({
              width: { size, type: WidthType.DXA },
              margins: { top: 60, bottom: 60, left: 100, right: 100 },
              ...(head ? { shading: { fill: 'E8EEF4' } } : {}),
              children: [new Paragraph({ children: runs(String(row[i] ?? ''), head) })],
            }),
        ),
      });
    }),
  });
}

const LEVELS = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3 } as const;

export async function makeDocx(title: string, blocks: Block[], lang: Lang): Promise<Uint8Array> {
  const { font, tag } = EAST_ASIA_FONT[lang];
  const children = blocks.flatMap((b): Array<Paragraph | Table> => {
    switch (b.type) {
      case 'heading':
        return [new Paragraph({ heading: LEVELS[b.level], children: runs(b.text) })];
      case 'paragraph':
        return [new Paragraph({ children: runs(b.text), spacing: { after: 160 } })];
      case 'bullets':
        return b.items.map((item) => new Paragraph({ children: runs(item), bullet: { level: 0 } }));
      case 'table':
        // 표 뒤에 빈 문단을 둔다: 잇닿은 두 표가 하나로 합쳐지지 않는다.
        return [table(b), new Paragraph({})];
    }
  });
  const doc = new Document({
    title,
    styles: { default: { document: { run: { size: 22, font: { ascii: 'Calibri', hAnsi: 'Calibri', eastAsia: font }, language: { value: 'en-US', eastAsia: tag } } } } },
    sections: [{ children: [...(title ? [new Paragraph({ heading: HeadingLevel.TITLE, children: runs(title) })] : []), ...children] }],
  });
  return new Uint8Array(await Packer.toBuffer(doc));
}
