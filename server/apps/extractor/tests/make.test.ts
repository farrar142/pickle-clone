import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { documentText } from '../src/documents.js';
import { MAKE_LIMITS } from '../src/make/content.js';
import { makeDocument } from '../src/make/index.js';
import { layout } from '../src/make/pptx.js';
import { sheetNames } from '../src/make/xlsx.js';
import { pdfText } from '../src/tools.js';
import { inflate, readZip } from '../src/zip.js';

const make = (request: unknown) => makeDocument(new TextEncoder().encode(JSON.stringify(request)));
const xmlOf = (bytes: Uint8Array) => readZip(bytes).map((e) => (/\.(xml|rels)$/.test(e.name) ? new TextDecoder().decode(inflate(e, Number.MAX_SAFE_INTEGER)) : '')).join('');

/** poppler 와 Noto CJK 글꼴은 풀이기 이미지와 CI 에 있다. 없는 개발 기계에서만 PDF 읽기를 건너뛴다. */
function canReadPdf(): boolean {
  try {
    execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
    return existsSync('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc');
  } catch {
    return false;
  }
}

const KO = '회의 안건 정리';
const JA = '会議の議題まとめ';
const blocks = [
  { type: 'heading', level: 1, text: KO },
  { type: 'paragraph', text: `${JA}。カタカナ\u0001` },
  { type: 'bullets', items: ['준비물', '持ち物'] },
  { type: 'table', header: ['항목', '金額'], rows: [['=1+1', 12000]] },
];

describe('만든 문서를 다시 읽는다', () => {
  it('워드·엑셀·PPT 의 한국어·일본어 글이 그대로이고 수식·바깥 링크가 없다', async () => {
    const docx = await make({ format: 'docx', title: KO, lang: 'ja', content: { blocks } });
    for (const s of [KO, JA, 'カタカナ', '持ち物', '=1+1', '12000']) expect(documentText('docx', docx)).toContain(s);

    const pptx = await make({ format: 'pptx', title: KO, lang: 'ko', content: { slides: [{ title: KO, bullets: [JA] }, { title: '表', table: { header: ['항목'], rows: [['=SUM(A1)']] } }] } });
    for (const s of [KO, JA, '[슬라이드 2]', '항목', '=SUM(A1)']) expect(documentText('pptx', pptx)).toContain(s);

    const xlsx = await make({ format: 'xlsx', title: KO, lang: 'ko', content: { sheets: [{ name: '예산/予算', rows: [['항목', '金額'], [JA, 12000], ['=1+1', 'http://example.com']] }] } });
    expect(documentText('xlsx', xlsx)).toBe(`[예산 予算]\n항목\t金額\n${JA}\t12000\n=1+1\thttp://example.com`);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Buffer.from(xlsx) as never);
    expect(book.worksheets[0]!.getCell('A3').type).toBe(ExcelJS.ValueType.String);
    expect(book.worksheets[0]!.getCell('B2').value).toBe(12000);

    for (const file of [docx, pptx, xlsx]) {
      expect(xmlOf(file)).not.toContain('TargetMode="External"');
      expect(xmlOf(file)).not.toMatch(/<f[ >]/);
    }
  });

  it.skipIf(!process.env.CI && !canReadPdf())('PDF 의 한국어·일본어 글이 그대로다', async () => {
    for (const lang of ['ko', 'ja']) {
      const pdf = await make({ format: 'pdf', title: KO, lang, content: { blocks: [...blocks, { type: 'paragraph', text: '이모지 😀 뒤' }] } });
      const text = await pdfText(pdf);
      for (const s of [KO, JA, 'カタカナ', '持ち物', '항목', '=1+1', '12000', '이모지']) expect(text).toContain(s);
    }
  });
});

describe('슬라이드 나누기', () => {
  it('긴 글과 긴 표는 다음 장으로 넘기고 머리 줄을 다시 놓는다', () => {
    const long = '여러 줄에 걸쳐 접히는 긴 설명 문장입니다. '.repeat(6);
    const pages = layout([
      { title: 'a', bullets: Array.from({ length: 12 }, () => long) },
      { title: 'b', table: { header: ['이름'], rows: Array.from({ length: 40 }, (_, i) => [`${i}`]) } },
    ]);
    const text = pages.filter((p) => p.title === 'a');
    const tables = pages.filter((p) => p.title === 'b');
    expect(text.length).toBeGreaterThan(1);
    expect(text.flatMap((p) => p.items)).toHaveLength(12);
    expect(tables.length).toBeGreaterThan(1);
    expect(tables.every((p) => p.table!.header)).toBe(true);
    expect(tables.flatMap((p) => p.table!.rows)).toHaveLength(40);
    expect(layout([{ title: '표지' }, { title: 'a', text: '한 줄', table: { rows: [['1']] } }])).toHaveLength(2);
  });
});

describe('슬라이드 모양', () => {
  const xmlAt = (bytes: Uint8Array, name: string) => new TextDecoder().decode(inflate(readZip(bytes).find((e) => e.name === name)!, Number.MAX_SAFE_INTEGER));

  it('장을 덧붙이지 않고 낸 슬라이드 수대로 만든다', async () => {
    const slides = Array.from({ length: 5 }, (_, i) => ({ title: `안건 ${i + 1}`, bullets: ['예산'] }));
    const pptx = await make({ format: 'pptx', title: '3분기 회의', lang: 'ko', content: { slides } });
    const names = readZip(pptx).map((e) => e.name).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n));
    expect(names).toHaveLength(5);
    for (const name of names) expect(xmlAt(pptx, name)).toContain('2F5D8A');
    expect(xmlOf(pptx)).not.toContain('<p:pic>');
    expect(layout(slides).some((p) => p.cover)).toBe(false);
  });

  it('첫 슬라이드가 제목과 짧은 글뿐이면 제목 장 모양이다', () => {
    const rest = { title: '일정', text: '다음 주' };
    expect(layout([{ title: '3분기 회의', text: '12월' }, rest]).map((p) => p.cover ?? false)).toEqual([true, false]);
    expect(layout([{ title: '3분기 회의', text: '긴 설명입니다. '.repeat(20) }, rest])[0]!.cover).toBeUndefined();
  });
});

describe('한도와 모양', () => {
  it('넘으면 too_big, 모양이 틀리면 unsupported', async () => {
    const doc = (content: unknown, format = 'docx') => make({ format, title: '', content });
    const paragraph = (length: number) => ({ type: 'paragraph', text: '가'.repeat(length) });
    const big: Array<[unknown, string?]> = [
      [{ blocks: [paragraph(MAKE_LIMITS.chars), paragraph(1)] }],
      [{ slides: Array.from({ length: MAKE_LIMITS.slides + 1 }, () => ({ title: 'a' })) }, 'pptx'],
      // 입력은 한 장이어도 나눈 뒤 30장을 넘으면 거절한다.
      [{ slides: [{ title: 'a', bullets: Array.from({ length: 400 }, () => '가') }] }, 'pptx'],
      [{ sheets: Array.from({ length: MAKE_LIMITS.sheets + 1 }, () => ({ name: 'a', rows: [] })) }, 'xlsx'],
      [{ sheets: [{ name: 'a', rows: Array.from({ length: 2501 }, () => Array(20).fill('')) }] }, 'xlsx'],
    ];
    for (const [content, format] of big) await expect(doc(content, format)).rejects.toMatchObject({ code: 'too_big' });
    for (const content of [{}, { blocks: [] }, { blocks: [{ type: 'image' }] }]) await expect(doc(content)).rejects.toMatchObject({ code: 'unsupported' });
    await expect(doc({ blocks: [paragraph(1)] }, 'hwp')).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('시트 이름은 엑셀이 받는 것으로, 겹치지 않게', () => {
    expect(sheetNames(['a/b', 'A b', '', 'x'.repeat(40)])).toEqual(['a b', 'A b-2', 'Sheet3', 'x'.repeat(31)]);
  });
});
