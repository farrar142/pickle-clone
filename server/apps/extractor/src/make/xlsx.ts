import ExcelJS from 'exceljs';
import type { Sheet } from './content.js';
import { widthOf, wrap } from './measure.js';

/** 열 너비 1 은 반각 한 글자쯤이고, 전각은 그 1.8배를 잡는다. */
const UNITS_PER_EM = 1.8;

/** 엑셀이 받는 시트 이름: 31자까지, `[]:*?/\` 없이, 겹치지 않게. */
export function sheetNames(names: string[]): string[] {
  const taken = new Set<string>(['history']);
  return names.map((raw, i) => {
    const base = raw.replace(/[[\]:*?/\\\n]/g, ' ').replace(/^'+|'+$/g, '').trim().slice(0, 31) || `Sheet${i + 1}`;
    let out = base;
    for (let n = 2; taken.has(out.toLowerCase()); n++) out = `${base.slice(0, 31 - String(n).length - 1)}-${n}`;
    taken.add(out.toLowerCase());
    return out;
  });
}

/** 칸의 글은 모두 글자로 넣는다. `=` 로 시작해도 수식이 되지 않고, 링크도 만들지 않는다. */
export async function makeXlsx(title: string, sheets: Sheet[]): Promise<Uint8Array> {
  const book = new ExcelJS.Workbook();
  book.title = title;
  const names = sheetNames(sheets.map((s) => s.name));
  for (const [i, sheet] of sheets.entries()) {
    const out = book.addWorksheet(names[i], { views: [{ state: 'frozen', ySplit: 1 }], pageSetup: { paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } });
    out.addRows(sheet.rows);
    const columns = Math.max(0, ...sheet.rows.map((r) => r.length));
    for (let c = 1; c <= columns; c++) {
      const longest = sheet.rows.reduce((max, row) => Math.max(max, ...String(row[c - 1] ?? '').split('\n').map((line) => widthOf(line) * UNITS_PER_EM)), 0);
      const column = out.getColumn(c);
      column.width = Math.min(60, Math.max(8, Math.ceil(longest) + 2));
      column.alignment = { wrapText: true, vertical: 'top' };
    }
    if (sheet.rows.length) out.getRow(1).font = { bold: true };
    // 접힌 칸의 행 높이는 파일에 적는다: 여는 프로그램이 늘 맞춰 주지는 않는다.
    for (const [r, row] of sheet.rows.entries()) {
      const lines = Math.max(1, ...row.map((cell, c) => wrap(String(cell), (out.getColumn(c + 1).width! - 1) / UNITS_PER_EM).length));
      // 엑셀의 행 높이는 409pt 까지다.
      if (lines > 1) out.getRow(r + 1).height = Math.min(409, lines * 16);
    }
  }
  return new Uint8Array(await book.xlsx.writeBuffer());
}
