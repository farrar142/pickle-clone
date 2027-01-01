import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { documentText, kindOf } from '../src/documents.js';
import { editDocument, type Edit, type EditFailure } from '../src/edit.js';
import { makeDocument } from '../src/make/index.js';
import { inflate, readZip } from '../src/zip.js';
import { zipOf } from './zipFixture.js';

const make = (format: string, content: unknown, title = '견적서') => makeDocument(new TextEncoder().encode(JSON.stringify({ format, title, lang: 'ko', content })));
const blocks = [
  { type: 'paragraph', text: '받는 분: 김민수' },
  { type: 'paragraph', text: '합계는 <100> & 부가세 별도' },
  { type: 'table', header: ['품목', '수량'], rows: [['의자', 2]] },
];
const done = (out: Uint8Array | EditFailure): Uint8Array => {
  if (!(out instanceof Uint8Array)) throw new Error(`${out.failed} ${out.at}`);
  return out;
};
const part = (bytes: Uint8Array, name: string) => new TextDecoder().decode(inflate(readZip(bytes).find((e) => e.name === name)!, Number.MAX_SAFE_INTEGER));

describe('한글(hwpx) 만들기', () => {
  it('풀이기가 다시 읽고, mimetype 이 압축 없이 맨 앞이다', async () => {
    const file = await make('hwpx', { blocks: [{ type: 'heading', level: 1, text: '개요' }, { type: 'bullets', items: ['하나'] }, ...blocks] });
    expect(kindOf(file, 'a.hwpx')).toBe('hwpx');
    const text = documentText('hwpx', file);
    for (const s of ['견적서', '개요', '• 하나', '받는 분: 김민수', '합계는 <100> & 부가세 별도', '의자', '2']) expect(text).toContain(s);
    const [first] = readZip(file);
    expect([first!.name, first!.method]).toEqual(['mimetype', 0]);
  });
});

describe.each(['docx', 'hwpx'] as const)('%s 고치기', (format) => {
  it('글·문단·표의 줄을 바꾸고 원래 파일은 그대로다', async () => {
    const file = await make(format, { blocks });
    const before = documentText(format, file);
    const edits: Edit[] = [
      { type: 'replace_text', find: '김민수', replace: '이서연' },
      { type: 'replace_text', find: '<100>', replace: '<200>' },
      { type: 'add_paragraph', after: '받는 분', text: '참조: 박지훈' },
      { type: 'add_row', table: 1, values: ['책상', 5] },
    ];
    const text = documentText(format, done(editDocument(file, edits)));
    expect(text).toMatch(/받는 분: 이서연\n+참조: 박지훈/);
    expect(text).toContain('<200> & 부가세');
    expect(text).toMatch(/의자\n+2\n+책상\n+5/);
    expect(documentText(format, file)).toBe(before);
  });

  it('없는 글, 여럿인 글, 못 하는 일은 까닭을 돌려준다', async () => {
    const file = await make(format, { blocks: [{ type: 'paragraph', text: '가나 가나' }] });
    expect(editDocument(file, [{ type: 'replace_text', find: '다라', replace: '마' }])).toEqual({ failed: 'not_found', at: 1 });
    expect(editDocument(file, [{ type: 'replace_text', find: '가나', replace: '마' }])).toEqual({ failed: 'many', at: 1 });
    expect(documentText(format, done(editDocument(file, [{ type: 'replace_text', find: '가나', replace: '마', all: true }])))).toContain('마 마');
    expect(editDocument(file, [{ type: 'set_cell', sheet: 'a', cell: 'A1', value: 1 }])).toEqual({ failed: 'unsupported', at: 1 });
    expect(editDocument(file, [{ type: 'add_row', table: 1, values: ['a'] }])).toEqual({ failed: 'not_found', at: 1 });
  });
});

describe('서식을 둔 채 바꾼다', () => {
  it('여러 토막에 걸친 글은 첫 토막의 서식으로 바뀌고 나머지 서식은 남는다', () => {
    const xml = '<w:document xmlns:w="w"><w:body><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>회의는 월</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>요일 오전</w:t></w:r></w:p></w:body></w:document>';
    const out = done(editDocument(zipOf([{ name: 'word/document.xml', data: xml }]), [{ type: 'replace_text', find: '월요일', replace: '수요일' }]));
    const after = part(out, 'word/document.xml');
    expect(after).toContain('<w:b/></w:rPr><w:t xml:space="preserve">회의는 수요일</w:t>');
    expect(after).toContain('<w:i/></w:rPr><w:t xml:space="preserve"> 오전</w:t>');
  });
});

describe('PPT·엑셀 고치기', () => {
  it('PPT 의 글과 표', async () => {
    const file = await make('pptx', { slides: [{ title: '목표', bullets: ['매출 10억'] }, { title: '표', table: { header: ['항목', '값'], rows: [['a', 1]] } }] });
    const text = documentText('pptx', done(editDocument(file, [{ type: 'replace_text', find: '10억', replace: '12억' }, { type: 'add_row', table: 1, values: ['b', 2] }])));
    expect(text).toContain('매출 12억');
    expect(text).toMatch(/b\n+2/);
  });

  it('엑셀의 칸과 줄. 서식은 남고 = 로 시작해도 글자다', async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('예산');
    sheet.addRows([['항목', '금액'], ['식비', 100]]);
    sheet.getCell('B2').numFmt = '#,##0';
    sheet.getCell('C2').value = { formula: 'B2*2', result: 200 };
    const file = new Uint8Array(await book.xlsx.writeBuffer());
    const out = done(editDocument(file, [
      { type: 'set_cell', sheet: '예산', cell: 'B2', value: 1500 },
      { type: 'set_cell', sheet: '예산', cell: 'D5', value: '=1+1' },
      { type: 'add_row', sheet: '예산', values: ['교통', 300] },
      { type: 'replace_text', find: '식비', replace: '밥값' },
    ]));
    const read = new ExcelJS.Workbook();
    await read.xlsx.load(Buffer.from(out) as never);
    const got = read.getWorksheet('예산')!;
    expect([got.getCell('B2').value, got.getCell('B2').numFmt]).toEqual([1500, '#,##0']);
    expect(got.getCell('D5').value).toBe('=1+1');
    expect([got.getCell('A6').value, got.getCell('B6').value]).toEqual(['교통', 300]);
    expect(got.getCell('A2').value).toBe('밥값');
    expect(got.getCell('C2').formula).toBe('B2*2');
    expect(editDocument(file, [{ type: 'set_cell', sheet: '없음', cell: 'A1', value: 1 }])).toEqual({ failed: 'not_found', at: 1 });
  });
});
