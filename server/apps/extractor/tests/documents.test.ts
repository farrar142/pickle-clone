import CFB from 'cfb';
import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { documentText, kindOf } from '../src/documents.js';
import { zipOf } from './zipFixture.js';

const bytes = (s: string) => new TextEncoder().encode(s);

/** 문단 하나짜리 HWP 5.0. 표 같은 확장 조판 문자(8칸)를 하나 끼운다. */
function hwp(text: string, flags = 1): Uint8Array {
  const units = [...text].map((c) => c.charCodeAt(0));
  const body = Buffer.alloc((8 + units.length + 1) * 2);
  [11, 0, 0, 0, 0, 0, 0, 11, ...units, 13].forEach((u, i) => body.writeUInt16LE(u, i * 2));
  const head = Buffer.alloc(4);
  head.writeUInt32LE((67 | (body.length << 20)) >>> 0, 0);
  const header = Buffer.alloc(256);
  header.write('HWP Document File', 0);
  header.writeUInt32LE(flags, 36);
  const file = CFB.utils.cfb_new();
  CFB.utils.cfb_add(file, 'FileHeader', header);
  CFB.utils.cfb_add(file, 'BodyText/Section0', deflateRawSync(Buffer.concat([head, body])));
  return new Uint8Array(CFB.write(file, { type: 'buffer' }) as Buffer);
}

const docx = zipOf([{ name: 'word/document.xml', data: '<w:document><w:p><w:r><w:t>준비물 &amp; 일정</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">12,000원</w:t></w:r></w:p></w:document>' }]);
const xlsx = zipOf([
  { name: 'xl/workbook.xml', data: '<workbook><sheets><sheet name="견적" sheetId="1"/></sheets></workbook>' },
  { name: 'xl/sharedStrings.xml', data: '<sst><si><t>합계</t></si></sst>' },
  { name: 'xl/worksheets/sheet1.xml', data: '<worksheet><row><c r="A1" t="s"><v>0</v></c><c r="B1"><f>SUM(1)</f><v>45000</v></c></row></worksheet>' },
]);
const pptx = zipOf([{ name: 'ppt/presentation.xml' }, { name: 'ppt/slides/slide10.xml', data: '<a:p><a:t>열째</a:t></a:p>' }, { name: 'ppt/slides/slide2.xml', data: '<a:p><a:t>둘째</a:t></a:p>' }]);
const hwpx = zipOf([{ name: 'mimetype', data: 'application/hwp+zip', method: 0 }, { name: 'Contents/section0.xml', data: '<hp:p><hp:run><hp:t>가정통신문</hp:t></hp:run></hp:p>' }]);

describe('종류 판정', () => {
  it('확장자와 앞머리가 다르면 앞머리를 따른다', () => {
    const cases: Array<[Uint8Array, string, string]> = [
      [bytes('%PDF-1.7\n'), 'a.txt', 'pdf'],
      [docx, 'a.zip', 'docx'],
      [xlsx, 'a', 'xlsx'],
      [pptx, 'a', 'pptx'],
      [hwpx, 'a', 'hwpx'],
      [hwp('x'), 'a', 'hwp'],
      [zipOf([{ name: 'a.txt', data: 'x' }]), 'a.docx', 'zip'],
      [bytes('이름,값\n'), 'a.csv', 'text'],
      [new Uint8Array([0xc7, 0xd1]), 'a.txt', 'text'],
      [new Uint8Array([1, 0, 2]), 'a.txt', 'other'],
      [bytes('hello'), 'a.bin', 'other'],
      [new Uint8Array([0x37, 0x7a, 0xbc, 0xaf]), 'a.7z', 'other'],
    ];
    for (const [data, name, kind] of cases) expect(kindOf(data, name), name + kind).toBe(kind);
  });
});

describe('뽑은 글', () => {
  it('문서 형식마다 글과 저장된 값을 꺼낸다', () => {
    expect(documentText('docx', docx)).toBe('준비물 & 일정\n12,000원');
    expect(documentText('xlsx', xlsx)).toBe('[견적]\n합계\t45000');
    expect(documentText('pptx', pptx)).toBe('[슬라이드 1]\n둘째\n[슬라이드 2]\n열째');
    expect(documentText('hwpx', hwpx)).toBe('가정통신문');
    expect(documentText('hwp', hwp('체육복'))).toBe('체육복');
    expect(documentText('text', new Uint8Array([0xc7, 0xd1, 0xb1, 0xdb]))).toBe('한글');
  });

  it('긴 글은 자르고 잘렸다고 적는다. 암호 걸린 hwp 는 열지 않는다', () => {
    expect(documentText('text', bytes('가'.repeat(20)), 5)).toBe('가'.repeat(5) + '\n(길어서 여기서 잘렸다)');
    expect(() => documentText('hwp', hwp('x', 3))).toThrow(expect.objectContaining({ code: 'encrypted' }));
  });
});
