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

describe('엑셀의 여러 칸이 쓰는 글과 수식', () => {
  const book = async (fill: (sheet: ExcelJS.Worksheet) => void) => {
    const b = new ExcelJS.Workbook();
    fill(b.addWorksheet('장부'));
    return new Uint8Array(await b.xlsx.writeBuffer({ useSharedStrings: true }));
  };
  const open = async (bytes: Uint8Array) => {
    const b = new ExcelJS.Workbook();
    await b.xlsx.load(Buffer.from(bytes) as never);
    return b.getWorksheet('장부')!;
  };

  it('같은 글을 쓰는 칸의 수를 센다', async () => {
    const file = await book((s) => s.addRows([['미납'], ['미납'], ['완료']]));
    expect(editDocument(file, [{ type: 'replace_text', find: '미납', replace: '완납' }])).toEqual({ failed: 'many', at: 1 });
    const all = await open(done(editDocument(file, [{ type: 'replace_text', find: '미납', replace: '완납', all: true }])));
    expect([all.getCell('A1').value, all.getCell('A2').value]).toEqual(['완납', '완납']);
    const one = await open(done(editDocument(file, [{ type: 'set_cell', sheet: '장부', cell: 'A2', value: '완납' }])));
    expect([one.getCell('A1').value, one.getCell('A2').value]).toEqual(['미납', '완납']);
    // 아무 칸도 쓰지 않는 글은 없는 것이다.
    expect(editDocument(file, [{ type: 'set_cell', sheet: '장부', cell: 'A3', value: 1 }, { type: 'replace_text', find: '완료', replace: '끝' }])).toEqual({ failed: 'not_found', at: 2 });
  });

  it('공유 수식의 머리 칸에 값을 넣어도 딸린 칸의 수식은 남는다', async () => {
    const file = await book((s) => {
      s.addRows([[1, 10], [2, 20], [3, 30]]);
      s.fillFormula('C1:C3', 'A1*$B$1+SUM(B1:B2)&"A1"', [1, 2, 3]);
    });
    const got = await open(done(editDocument(file, [{ type: 'set_cell', sheet: '장부', cell: 'C1', value: 5 }])));
    expect(got.getCell('C1').value).toBe(5);
    expect([got.getCell('C2').formula, got.getCell('C3').formula]).toEqual(['A2*$B$1+SUM(B2:B3)&"A1"', 'A3*$B$1+SUM(B3:B4)&"A1"']);
  });

  it('글을 바꾼 뒤 다시 계산한다', async () => {
    const file = await book((s) => s.addRows([['가']]));
    const out = done(editDocument(file, [{ type: 'replace_text', find: '가', replace: '나' }]));
    expect(part(out, 'xl/workbook.xml')).toContain('fullCalcOnLoad="1"');
  });
});

describe('변경 추적이 있는 문단을 본뜬다', () => {
  it('지금 서식만 따라간다', () => {
    const xml =
      '<w:document xmlns:w="w"><w:body><w:p><w:pPr><w:jc w:val="center"/><w:rPr><w:ins w:id="1" w:author="a"/></w:rPr><w:pPrChange w:id="2" w:author="a"><w:pPr><w:jc w:val="left"/></w:pPr></w:pPrChange></w:pPr>' +
      '<w:r><w:rPr><w:b/><w:rPrChange w:id="3" w:author="a"><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr><w:t>안건</w:t></w:r></w:p></w:body></w:document>';
    const out = done(editDocument(zipOf([{ name: 'word/document.xml', data: xml }]), [{ type: 'add_paragraph', after: '안건', text: '추가' }]));
    expect(part(out, 'word/document.xml')).toContain('</w:p><w:p><w:pPr><w:jc w:val="center"/><w:rPr></w:rPr></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">추가</w:t></w:r></w:p></w:body>');
  });
});
