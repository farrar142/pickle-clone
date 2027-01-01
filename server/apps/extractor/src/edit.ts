// 있는 워드·엑셀·PPT·hwpx 의 글과 칸만 바꾼다(명세 21 §10). 서식과 손대지 않은 부분은 그대로다.
import { kindOf, unescapeXml } from './documents.js';
import { ExtractFailure } from './error.js';
import { writeZip } from './zipWrite.js';
import { decodeName, inflate, readZip, ZIP_LIMITS } from './zip.js';

export type Edit =
  | { type: 'replace_text'; find: string; replace: string; all?: boolean }
  | { type: 'set_cell'; sheet: string; cell: string; value: string | number }
  | { type: 'add_paragraph'; after: string; text: string }
  | { type: 'add_row'; sheet?: string; table?: number; values: Array<string | number> };

/** 하지 못한 까닭과 그 편집의 차례(1부터). */
export interface EditFailure {
  failed: 'not_found' | 'many' | 'unsupported';
  at: number;
}

class Refused extends Error {
  constructor(readonly reason: EditFailure['failed']) {
    super(reason);
  }
}

const MAX_EDITS = 100;
const MAX_ROW = 1_048_576;

type Office = 'docx' | 'xlsx' | 'pptx' | 'hwpx';
type Parts = Map<string, Uint8Array>;

const xmlOf = (parts: Parts, name: string): string => {
  const data = parts.get(name);
  if (!data) throw new ExtractFailure('broken');
  return decodeName(data);
};
const put = (parts: Parts, name: string, xml: string) => parts.set(name, new TextEncoder().encode(xml));

// XML 에 못 넣는 글자는 뺀다.
// eslint-disable-next-line no-control-regex
const escape = (s: string) => s.replace(/[\u0000-\u0008\u000B-\u001F￾￿]|\p{Surrogate}/gu, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** 글이 든 조각들과, 그 글의 문단·글 태그. */
const TEXT: Record<Office, { files: RegExp; p: string; t: string }> = {
  docx: { files: /^word\/(?:document|header\d*|footer\d*|footnotes)\.xml$/, p: 'w:p', t: 'w:t' },
  pptx: { files: /^ppt\/slides\/slide\d+\.xml$/, p: 'a:p', t: 'a:t' },
  hwpx: { files: /^Contents\/section\d+\.xml$/, p: 'hp:p', t: 'hp:t' },
  xlsx: { files: /^xl\/(?:sharedStrings|worksheets\/sheet\d+)\.xml$/, p: '(?:si|is)', t: 't' },
};

const partNames = (parts: Parts, pattern: RegExp) => [...parts.keys()].filter((n) => pattern.test(n)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

/** XML 안의 글 한 토막. `open` 은 그 글을 여는 `<t>` 태그의 자리. */
interface Segment {
  from: number;
  to: number;
  text: string;
  open: [number, number];
}

/** 문단마다 그 글 토막들. 표 안의 문단처럼 겹친 문단은 안쪽이 제 글을 갖는다. */
function textRuns(xml: string, kind: Office): Segment[][] {
  const { p, t } = TEXT[kind];
  const token = new RegExp(`<${p}(?=[\\s>])[^>]*?(?<!/)>|</${p}>|(<${t}(?:\\s[^>]*?)?(?<!/)>)([\\s\\S]*?)</${t}>`, 'g');
  const done: Segment[][] = [];
  const open: Segment[][] = [];
  for (const m of xml.matchAll(token)) {
    if (m[1] !== undefined) {
      const into = open.at(-1);
      if (!into) continue;
      const tag: [number, number] = [m.index, m.index + m[1].length];
      let at = tag[1];
      // hwpx 의 글 태그는 탭·줄 바꿈 태그를 품는다: 글만 토막으로 센다.
      for (const piece of m[2]!.split(/(<[^>]*>)/)) {
        if (piece && !piece.startsWith('<')) into.push({ from: at, to: at + piece.length, text: unescapeXml(piece), open: tag });
        at += piece.length;
      }
    } else if (m[0].startsWith('</')) {
      const closed = open.pop();
      if (closed?.length) done.push(closed);
    } else open.push([]);
  }
  return done.sort((a, b) => a[0]!.from - b[0]!.from);
}

const textOf = (segments: Segment[]) => segments.map((s) => s.text).join('');

const splice = (xml: string, changes: Array<{ from: number; to: number; with: string }>): string =>
  [...changes].sort((a, b) => b.from - a.from || b.to - a.to).reduce((out, c) => out.slice(0, c.from) + c.with + out.slice(c.to), xml);

/** 앞뒤 공백을 지키라는 표시. 워드와 엑셀만 본다. */
const keepSpace = (kind: Office, open: string): string => ((kind === 'docx' || kind === 'xlsx') && !open.includes('xml:space') ? `${open.slice(0, -1)} xml:space="preserve">` : open);

/** 바꾼 문단의 줄 배치 기록은 맞지 않으므로 지운다(한글이 다시 잡는다). */
const dropLayout = (kind: Office, xml: string) => (kind === 'hwpx' ? xml.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>|<hp:linesegarray\/>/g, '') : xml);

const positions = (text: string, find: string): number[] => {
  const out: number[] = [];
  for (let at = text.indexOf(find); at >= 0; at = text.indexOf(find, at + find.length)) out.push(at);
  return out;
};

/** 공유 글(`<si>`)마다 그것을 쓰는 칸의 수. */
function sharedUses(parts: Parts): Map<number, number> {
  const uses = new Map<number, number>();
  for (const name of partNames(parts, /^xl\/worksheets\/[^/]+\.xml$/)) {
    for (const [cell] of xmlOf(parts, name).matchAll(CELL)) {
      if (attr(cell.slice(0, cell.indexOf('>') + 1), 't') !== 's') continue;
      const index = Number(/<v>(\d+)<\/v>/.exec(cell)?.[1] ?? -1);
      uses.set(index, (uses.get(index) ?? 0) + 1);
    }
  }
  return uses;
}

/** 문단마다 화면에 나오는 곳의 수. 엑셀의 공유 글은 쓰는 칸의 수이고, 나머지는 하나다. */
function shownTimes(parts: Parts, name: string, xml: string, paragraphs: Segment[][]): number[] {
  if (name !== 'xl/sharedStrings.xml') return paragraphs.map(() => 1);
  const starts = [...xml.matchAll(/<si(?=[\s/>])/g)].map((m) => m.index);
  const uses = sharedUses(parts);
  let index = -1;
  return paragraphs.map((segments) => {
    while (index + 1 < starts.length && starts[index + 1]! < segments[0]!.from) index++;
    return uses.get(index) ?? 0;
  });
}

function replaceText(parts: Parts, kind: Office, { find, replace, all }: Extract<Edit, { type: 'replace_text' }>) {
  if (!find || /[\n\t]/.test(find)) throw new Refused('unsupported');
  const files = partNames(parts, TEXT[kind].files).map((name) => {
    const xml = xmlOf(parts, name);
    const runs = textRuns(xml, kind);
    const times = shownTimes(parts, name, xml, runs);
    return { name, xml, paragraphs: runs.map((segments, i) => ({ segments, times: times[i]!, hits: positions(textOf(segments), find) })) };
  });
  const count = files.reduce((sum, f) => sum + f.paragraphs.reduce((n, p) => n + p.hits.length * p.times, 0), 0);
  if (!count) throw new Refused('not_found');
  if (count > 1 && !all) throw new Refused('many');
  for (const file of files) {
    const changes: Array<{ from: number; to: number; with: string }> = [];
    for (const { segments, hits } of file.paragraphs) {
      if (!hits.length) continue;
      // 토막마다 남길 글: 걸친 글의 첫 토막이 새 글을 받아 그 서식이 남는다.
      let start = 0;
      for (const segment of segments) {
        const end = start + segment.text.length;
        let out = '';
        let from = start;
        let touched = false;
        for (const hit of hits) {
          const stop = hit + find.length;
          if (stop <= start || hit >= end) continue;
          touched = true;
          if (hit >= from) out += segment.text.slice(from - start, hit - start) + (hit >= start ? replace : '');
          from = Math.min(stop, end);
        }
        start = end;
        if (!touched) continue;
        out += segment.text.slice(from - (end - segment.text.length));
        changes.push({ from: segment.from, to: segment.to, with: escape(out) });
        const [a, b] = segment.open;
        if (!changes.some((c) => c.from === a)) changes.push({ from: a, to: b, with: keepSpace(kind, file.xml.slice(a, b)) });
      }
    }
    if (changes.length) put(parts, file.name, dropLayout(kind, splice(file.xml, changes)));
  }
}

/** `at` 을 품은 가장 안쪽 `<tag>` 의 범위. */
function enclosing(xml: string, tag: string, at: number): { from: number; to: number } | null {
  const token = new RegExp(`<${tag}(?=[\\s/>])[^>]*?(/?)>|</${tag}>`, 'g');
  const open: number[] = [];
  for (const m of xml.matchAll(token)) {
    if (m[0].startsWith('</')) {
      const from = open.pop();
      if (from !== undefined && from <= at && m.index >= at) return { from, to: m.index + m[0].length };
    } else if (m[1] !== '/') open.push(m.index);
  }
  return null;
}

/** [element] 의 서식을 따른 새 문단들. */
function paragraphsLike(kind: Office, element: string, textAt: number, text: string): string {
  const lines = text.split('\n');
  if (kind === 'hwpx') {
    const open = /^<hp:p[^>]*>/.exec(element)![0].replace(/pageBreak="1"/, 'pageBreak="0"').replace(/columnBreak="1"/, 'columnBreak="0"');
    const char = [...element.slice(0, textAt).matchAll(/<hp:run[^>]*charPrIDRef="(\d+)"/g)].at(-1)?.[1] ?? '0';
    return lines.map((l) => `${open}<hp:run charPrIDRef="${char}"><hp:t>${escape(l)}</hp:t></hp:run></hp:p>`).join('');
  }
  const ns = kind === 'docx' ? 'w' : 'a';
  // 변경 추적의 옛 서식과 표시는 본뜨지 않는다.
  const now = (xml: string) => xml.replace(/<w:(pPrChange|rPrChange|sectPrChange)(?=[\s/>])[^>]*?(?:\/>|>[\s\S]*?<\/w:\1>)/g, '').replace(/<w:(?:ins|del|moveFrom|moveTo)(?=[\s/])[^>]*\/>/g, '');
  const head = now(element.slice(0, textAt));
  const source = head + now(element.slice(textAt));
  const props = new RegExp(`<${ns}:pPr(?:\\s[^>]*)?/>|<${ns}:pPr(?:\\s[^>]*)?>[\\s\\S]*?</${ns}:pPr>`).exec(source)?.[0] ?? '';
  const runs = [...head.matchAll(new RegExp(`<${ns}:r(?:\\s[^>]*)?>`, 'g'))];
  const run = source.slice(runs.at(-1)?.index ?? 0);
  const look = new RegExp(`^<${ns}:r(?:\\s[^>]*)?>\\s*(<${ns}:rPr(?:\\s[^>]*)?/>|<${ns}:rPr(?:\\s[^>]*)?>[\\s\\S]*?</${ns}:rPr>)`).exec(run)?.[1] ?? '';
  // 구역 설정은 한 곳에만 있어야 한다.
  const pPr = props.replace(/<w:sectPr[\s\S]*?<\/w:sectPr>|<w:sectPr[^>]*\/>/g, '');
  const space = kind === 'docx' ? ' xml:space="preserve"' : '';
  return lines.map((l) => `<${ns}:p>${pPr}<${ns}:r>${look}<${ns}:t${space}>${escape(l)}</${ns}:t></${ns}:r></${ns}:p>`).join('');
}

function addParagraph(parts: Parts, kind: Office, { after, text }: Extract<Edit, { type: 'add_paragraph' }>) {
  if (kind === 'xlsx' || (!after && kind === 'pptx')) throw new Refused('unsupported');
  const main = kind === 'docx' ? /^word\/document\.xml$/ : TEXT[kind].files;
  const found = partNames(parts, main).flatMap((name) => textRuns(xmlOf(parts, name), kind).map((segments) => ({ name, segments })));
  const hits = after ? found.filter((p) => textOf(p.segments).includes(after)) : found.slice(-1);
  if (!hits.length) throw new Refused('not_found');
  if (hits.length > 1) throw new Refused('many');
  const { name, segments } = hits[0]!;
  const xml = xmlOf(parts, name);
  const at = segments[0]!.from;
  const range = enclosing(xml, TEXT[kind].p, at)!;
  const added = paragraphsLike(kind, xml.slice(range.from, range.to), at - range.from, text);
  // 맨 끝: 마지막 글이 표 안이어도 문서의 끝에 붙인다.
  const end = !after && kind === 'docx' ? (/<w:sectPr(?![\s\S]*<\/w:p>)/.exec(xml)?.index ?? xml.lastIndexOf('</w:body>')) : !after ? xml.lastIndexOf('</hs:sec>') : range.to;
  put(parts, name, dropLayout(kind, splice(xml, [{ from: end, to: end, with: added }])));
}

const TABLE: Record<'docx' | 'pptx' | 'hwpx', { table: string; row: string; cell: string }> = {
  docx: { table: 'w:tbl', row: 'w:tr', cell: 'w:tc' },
  pptx: { table: 'a:tbl', row: 'a:tr', cell: 'a:tc' },
  hwpx: { table: 'hp:tbl', row: 'hp:tr', cell: 'hp:tc' },
};

/** [xml] 의 바로 아래 `<tag>` 들. 안에 겹친 것은 세지 않는다. */
function elements(xml: string, tag: string): Array<{ from: number; to: number }> {
  const token = new RegExp(`<${tag}(?=[\\s/>])[^>]*?(/?)>|</${tag}>`, 'g');
  const out: Array<{ from: number; to: number }> = [];
  let depth = 0;
  let from = 0;
  for (const m of xml.matchAll(token)) {
    if (m[0].startsWith('</')) {
      if (--depth === 0) out.push({ from, to: m.index + m[0].length });
    } else if (m[1] !== '/' && depth++ === 0) from = m.index;
  }
  return out;
}

/** 칸의 글을 [value] 하나로. 첫 글 토막의 서식을 쓴다. */
function fillCell(kind: 'docx' | 'pptx' | 'hwpx', cell: string, value: string): string {
  const { p, t } = TEXT[kind];
  const paragraphs = elements(cell, p);
  const first = paragraphs[0];
  if (!first) throw new Refused('unsupported');
  let body = cell.slice(first.from, first.to);
  const segments = textRuns(body, kind)[0];
  if (segments) {
    body = splice(body, segments.map((s, i) => ({ from: s.from, to: s.to, with: i ? '' : escape(value) })));
  } else {
    // 빈 칸: 글 태그를 만들어 넣는다.
    const ns = p.split(':')[0]!;
    const run = kind === 'hwpx' ? `<hp:run charPrIDRef="${/charPrIDRef="(\d+)"/.exec(body)?.[1] ?? '0'}"><hp:t>${escape(value)}</hp:t></hp:run>` : `<${ns}:r><${t}>${escape(value)}</${t}></${ns}:r>`;
    if (kind === 'hwpx') body = body.replace(/<hp:run[^>]*\/>/, '');
    const end = body.endsWith('/>') ? -1 : kind === 'pptx' && body.includes('<a:endParaRPr') ? body.indexOf('<a:endParaRPr') : body.lastIndexOf(`</${p}>`);
    body = end < 0 ? `${body.slice(0, -2)}>${run}</${p}>` : `${body.slice(0, end)}${run}${body.slice(end)}`;
  }
  return dropLayout(kind, splice(cell, [...paragraphs.slice(1).map((r) => ({ from: r.from, to: r.to, with: '' })), { from: first.from, to: first.to, with: body }]));
}

function addTableRow(parts: Parts, kind: 'docx' | 'pptx' | 'hwpx', number: number, values: Array<string | number>) {
  const names = { docx: /^word\/document\.xml$/, pptx: TEXT.pptx.files, hwpx: TEXT.hwpx.files }[kind];
  const tags = TABLE[kind];
  const tables = partNames(parts, names).flatMap((name) => elements(xmlOf(parts, name), tags.table).map((range) => ({ name, ...range })));
  const found = tables[number - 1];
  if (!found) throw new Refused('not_found');
  const xml = xmlOf(parts, found.name);
  let table = xml.slice(found.from, found.to);
  // 바깥 표 자신을 벗겨 안의 줄을 센다.
  const inside = table.indexOf('>') + 1;
  const rows = elements(table.slice(inside, table.lastIndexOf('</')), tags.row).map((r) => ({ from: r.from + inside, to: r.to + inside }));
  const last = rows.at(-1);
  if (!last) throw new Refused('unsupported');
  let row = table.slice(last.from, last.to);
  const cells = elements(row, tags.cell);
  // 세로로 이어진 칸을 베끼면 표가 깨진다.
  if (values.length > cells.length || /<w:vMerge|rowSpan="(?:[2-9]|\d\d)"|vMerge="1"/.test(row)) throw new Refused('unsupported');
  row = splice(row, cells.map((c, i) => ({ from: c.from, to: c.to, with: fillCell(kind, row.slice(c.from, c.to), String(values[i] ?? '')) })));
  if (kind === 'hwpx') row = row.replace(/rowAddr="\d+"/g, `rowAddr="${rows.length}"`).replace(/header="1"/g, 'header="0"');
  table = splice(table, [{ from: last.to, to: last.to, with: row }]);
  if (kind === 'hwpx') table = table.replace(/rowCnt="(\d+)"/, (_, n: string) => `rowCnt="${Number(n) + 1}"`);
  put(parts, found.name, splice(xml, [{ from: found.from, to: found.to, with: table }]));
}

const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

/** 시트 이름으로 그 XML 의 자리. */
function sheetPath(parts: Parts, sheet: string): string {
  const entry = [...xmlOf(parts, 'xl/workbook.xml').matchAll(/<sheet\s[^>]*>/g)].map((m) => m[0]).find((tag) => unescapeXml(attr(tag, 'name') ?? '') === sheet);
  const id = entry && attr(entry, 'r:id');
  const rel = [...xmlOf(parts, 'xl/_rels/workbook.xml.rels').matchAll(/<Relationship\s[^>]*>/g)].map((m) => m[0]).find((tag) => attr(tag, 'Id') === id);
  const target = rel && attr(rel, 'Target');
  if (!target) throw new Refused('not_found');
  return target.startsWith('/') ? target.slice(1) : `xl/${target}`;
}

const columnNumber = (letters: string) => [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const columnLetters = (n: number): string => (n > 26 ? columnLetters(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + ((n - 1) % 26));

/** 글은 글자로 넣는다: `=` 로 시작해도 수식이 되지 않는다. */
const cellXml = (ref: string, style: string | undefined, value: string | number): string => {
  const head = `<c r="${ref}"${style ? ` s="${style}"` : ''}`;
  return typeof value === 'number' && Number.isFinite(value) ? `${head}><v>${value}</v></c>` : `${head} t="inlineStr"><is><t xml:space="preserve">${escape(String(value))}</t></is></c>`;
};

const ROW = /<row\s[^>]*?(?:\/>|>[\s\S]*?<\/row>)/g;
const CELL = /<c\s[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g;

/** 수식의 상대 참조를 옮긴다. 글, 따옴표로 감싼 시트 이름, 표 참조는 그대로 둔다. */
function shiftFormula(formula: string, rows: number, columns: number): string {
  const col = (fixed: string, letters: string) => {
    if (fixed) return `$${letters}`;
    const n = columnNumber(letters) + columns;
    return n >= 1 ? columnLetters(n) : '#REF!';
  };
  const row = (fixed: string, digits: string) => (fixed ? `$${digits}` : Number(digits) + rows >= 1 ? String(Number(digits) + rows) : '#REF!');
  const refs = /(?<![\p{L}\p{N}_.$\\])(?:(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![\p{L}\p{N}_(!.])|(\$?)([A-Z]{1,3}):(\$?)([A-Z]{1,3})(?![\p{L}\p{N}_(!.$])|(\$?)(\d{1,7}):(\$?)(\d{1,7})(?![\p{L}\p{N}_.]))/gu;
  const move = (...m: string[]): string => {
    const [, c$, c, r$, r, a$, a, b$, b, x$, x, y$, y] = m;
    return c ? col(c$!, c) + row(r$!, r!) : a ? `${col(a$!, a)}:${col(b$!, b!)}` : `${row(x$!, x!)}:${row(y$!, y!)}`;
  };
  return formula
    .split(/("(?:[^"]|"")*"|'(?:[^']|'')*'|\[[^\]]*\])/)
    .map((piece, i) => (i % 2 ? piece : piece.replace(refs, move)))
    .join('');
}

const FORMULA = /<f(?=[\s/>])([^>]*?)(?:\/>|>([\s\S]*?)<\/f>)/;
const cellRef = (cell: string) => attr(cell.slice(0, cell.indexOf('>') + 1), 'r');

/** [ref] 가 공유 수식의 머리 칸이면 딸린 칸마다 제 수식을 적는다. */
function unshare(xml: string, ref: string): string {
  const head = [...xml.matchAll(CELL)].find((m) => cellRef(m[0]) === ref)?.[0];
  const master = head ? FORMULA.exec(head) : null;
  if (!master?.[2] || attr(master[1]!, 't') !== 'shared') return xml;
  const group = attr(master[1]!, 'si');
  const formula = unescapeXml(master[2]);
  const at = (r: string) => {
    const [, letters, digits] = /^([A-Z]+)(\d+)$/.exec(r)!;
    return [Number(digits), columnNumber(letters!)] as const;
  };
  const [row, column] = at(ref);
  return xml.replace(CELL, (cell) => {
    const own = cellRef(cell);
    const f = FORMULA.exec(cell);
    if (!own || own === ref || !f || attr(f[1]!, 't') !== 'shared' || attr(f[1]!, 'si') !== group) return cell;
    const [r, c] = at(own);
    return cell.replace(f[0], () => `<f>${escape(shiftFormula(formula, r - row, c - column))}</f>`);
  });
}

function setCell(xml: string, ref: string, value: string | number): string {
  const [, letters, digits] = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref)!;
  const number = Number(digits);
  const column = columnNumber(letters!);
  const data = unshare(xml.replace(/<sheetData\s*\/>/, '<sheetData></sheetData>'), ref);
  const rows = [...data.matchAll(ROW)];
  const row = rows.find((m) => Number(attr(m[0].slice(0, m[0].indexOf('>') + 1), 'r')) === number);
  if (!row) {
    const next = rows.find((m) => Number(attr(m[0], 'r')) > number);
    const at = next?.index ?? data.indexOf('</sheetData>');
    return splice(data, [{ from: at, to: at, with: `<row r="${number}">${cellXml(ref, undefined, value)}</row>` }]);
  }
  const open = row[0].slice(0, row[0].indexOf('>') + 1).replace(/\/>$/, '>').replace(/\sspans="[^"]*"/, '');
  const cells = [...row[0].matchAll(CELL)].map((m) => ({ xml: m[0], column: columnNumber(/\sr="([A-Z]+)/.exec(m[0])?.[1] ?? '') }));
  const same = cells.find((c) => c.column === column);
  const made = { xml: cellXml(ref, same && attr(same.xml.slice(0, same.xml.indexOf('>') + 1), 's'), value), column };
  const out = [...cells.filter((c) => c.column !== column), made].sort((a, b) => a.column - b.column);
  return splice(data, [{ from: row.index, to: row.index + row[0].length, with: `${open}${out.map((c) => c.xml).join('')}</row>` }]);
}

/** 수식의 계산 순서 기록을 버리고 열 때 다시 계산하게 한다. */
function recalculate(parts: Parts) {
  if (parts.delete('xl/calcChain.xml')) {
    for (const name of ['[Content_Types].xml', 'xl/_rels/workbook.xml.rels']) put(parts, name, xmlOf(parts, name).replace(/<(?:Override|Relationship)\s[^>]*calcChain[^>]*\/>/g, ''));
  }
  const book = xmlOf(parts, 'xl/workbook.xml');
  put(parts, 'xl/workbook.xml', /<calcPr[\s/>]/.test(book) ? book.replace(/<calcPr(?![^>]*fullCalcOnLoad)/, '<calcPr fullCalcOnLoad="1"') : book.replace(/<\/definedNames>|<\/sheets>(?![\s\S]*<\/definedNames>)/, '$&<calcPr fullCalcOnLoad="1"/>'));
}

function addSheetRow(parts: Parts, sheet: string, values: Array<string | number>) {
  const path = sheetPath(parts, sheet);
  let xml = xmlOf(parts, path);
  const rows = [...xml.matchAll(ROW)].map((m) => m[0]);
  const filled = rows.filter((r) => /<(?:v|is|f)[\s>]/.test(r));
  const last = filled.at(-1) ?? '';
  const number = Number(attr(last.slice(0, last.indexOf('>') + 1), 'r') ?? 0) + 1;
  if (number > MAX_ROW) throw new Refused('unsupported');
  const styles = new Map([...last.matchAll(CELL)].map((m) => [/\sr="([A-Z]+)/.exec(m[0])?.[1], attr(m[0].slice(0, m[0].indexOf('>') + 1), 's')]));
  for (const [i, value] of values.entries()) {
    const letters = columnLetters(i + 1);
    xml = setCell(xml, `${letters}${number}`, value);
    const style = styles.get(letters);
    if (style) xml = xml.replace(`<c r="${letters}${number}"`, `<c r="${letters}${number}" s="${style}"`);
  }
  put(parts, path, xml);
}

const isValue = (v: unknown): v is string | number => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));

function parsed(value: unknown): Edit {
  const e = (value ?? {}) as Record<string, unknown>;
  const text = (v: unknown): v is string => typeof v === 'string';
  if (e.type === 'replace_text' && text(e.find) && text(e.replace)) return { type: e.type, find: e.find, replace: e.replace, all: e.all === true };
  if (e.type === 'set_cell' && text(e.sheet) && text(e.cell) && /^[A-Za-z]{1,3}[1-9]\d{0,6}$/.test(e.cell) && isValue(e.value)) return { type: e.type, sheet: e.sheet, cell: e.cell.toUpperCase(), value: e.value };
  if (e.type === 'add_paragraph' && text(e.after) && text(e.text)) return { type: e.type, after: e.after, text: e.text };
  if (e.type === 'add_row' && Array.isArray(e.values) && e.values.length > 0 && e.values.length <= 100 && e.values.every(isValue)) {
    if (text(e.sheet)) return { type: e.type, sheet: e.sheet, values: e.values };
    const table = Number(e.table ?? 1);
    if (Number.isInteger(table) && table >= 1) return { type: e.type, table, values: e.values };
  }
  throw new Refused('unsupported');
}

function apply(parts: Parts, kind: Office, edit: Edit) {
  switch (edit.type) {
    case 'replace_text':
      replaceText(parts, kind, edit);
      return kind === 'xlsx' ? recalculate(parts) : undefined;
    case 'add_paragraph':
      return addParagraph(parts, kind, edit);
    case 'set_cell': {
      if (kind !== 'xlsx') throw new Refused('unsupported');
      const path = sheetPath(parts, edit.sheet);
      put(parts, path, setCell(xmlOf(parts, path), edit.cell, edit.value));
      return recalculate(parts);
    }
    case 'add_row':
      if (kind === 'xlsx') {
        if (edit.sheet === undefined) throw new Refused('unsupported');
        addSheetRow(parts, edit.sheet, edit.values);
        return recalculate(parts);
      }
      return addTableRow(parts, kind, edit.table ?? 1, edit.values);
  }
}

/** [bytes] 에 [edits] 를 차례로 댄 새 파일. 하나라도 못 하면 아무것도 만들지 않는다. */
export function editDocument(bytes: Uint8Array, edits: unknown): Uint8Array | EditFailure {
  const kind = kindOf(bytes, '');
  if (kind !== 'docx' && kind !== 'xlsx' && kind !== 'pptx' && kind !== 'hwpx') return { failed: 'unsupported', at: 0 };
  if (!Array.isArray(edits) || edits.length === 0 || edits.length > MAX_EDITS) return { failed: 'unsupported', at: 0 };
  const entries = readZip(bytes);
  if (entries.length > ZIP_LIMITS.entries * 10) throw new ExtractFailure('too_big');
  let left = ZIP_LIMITS.totalBytes;
  const parts: Parts = new Map(
    entries.map((entry) => {
      const data = inflate(entry, left);
      left -= data.byteLength;
      return [entry.name, data];
    }),
  );
  for (const [i, edit] of edits.entries()) {
    try {
      apply(parts, kind, parsed(edit));
    } catch (e) {
      if (e instanceof Refused) return { failed: e.reason, at: i + 1 };
      throw e;
    }
  }
  return writeZip([...parts].map(([name, data]) => ({ name, data, stored: name === 'mimetype' })));
}
