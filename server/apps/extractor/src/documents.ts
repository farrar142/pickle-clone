// 앞머리로 종류를 가르고(명세 15 §3.2) 문서에서 글을 꺼낸다. 매크로·스크립트·바깥 참조는 보지 않는다.
import CFB from 'cfb';
import { inflateRawSync } from 'node:zlib';
import { ExtractFailure } from './error.js';
import { decodeName, inflate, readZip, ZIP_LIMITS, type ZipEntry } from './zip.js';

export const TEXT_LIMIT = 1_000_000;
const CUT = '\n(길어서 여기서 잘렸다)';

export type Kind = 'pdf' | 'zip' | 'docx' | 'xlsx' | 'pptx' | 'hwpx' | 'hwp' | 'text' | 'other';

const starts = (b: Uint8Array, ...head: number[]) => head.every((v, i) => b[i] === v);
const TEXT_NAMES = /\.(txt|md|csv)$/i;

function cfbOf(bytes: Uint8Array): CFB.CFB$Container {
  try {
    return CFB.read(Buffer.from(bytes), { type: 'buffer' });
  } catch {
    throw new ExtractFailure('broken');
  }
}

export function kindOf(bytes: Uint8Array, name: string): Kind {
  if (starts(bytes, 0x25, 0x50, 0x44, 0x46)) return 'pdf';
  if (starts(bytes, 0x50, 0x4b)) {
    const names = new Set(readZip(bytes).map((e) => e.name));
    if (names.has('word/document.xml')) return 'docx';
    if (names.has('xl/workbook.xml')) return 'xlsx';
    if (names.has('ppt/presentation.xml')) return 'pptx';
    if (names.has('Contents/section0.xml')) return 'hwpx';
    return 'zip';
  }
  if (starts(bytes, 0xd0, 0xcf, 0x11, 0xe0)) {
    const file = cfbOf(bytes);
    // 암호를 건 docx·xlsx·pptx 는 OLE 안에 통째로 든다.
    if (CFB.find(file, 'EncryptedPackage')) throw new ExtractFailure('encrypted');
    return CFB.find(file, 'FileHeader') && CFB.find(file, '/BodyText/Section0') ? 'hwp' : 'other';
  }
  return TEXT_NAMES.test(name) && !bytes.subarray(0, 4096).includes(0) ? 'text' : 'other';
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
export const unescapeXml = (s: string) =>
  s.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (all, e: string) => {
    if (e[0] !== '#') return ENTITIES[e] ?? all;
    const code = e[1] === 'x' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/** zip 안 문서의 XML 을 이름으로 읽는다. 읽은 만큼 합계에서 뺀다. */
function xmlReader(bytes: Uint8Array) {
  const byName = new Map(readZip(bytes).map((e) => [e.name, e]));
  let left = ZIP_LIMITS.totalBytes;
  const read = (entry: ZipEntry) => {
    const out = inflate(entry, left);
    left -= out.byteLength;
    return decodeName(out);
  };
  return {
    read: (name: string) => {
      const entry = byName.get(name);
      return entry ? read(entry) : '';
    },
    /** 이름의 번호 차례. */
    numbered: (pattern: RegExp) =>
      [...byName.keys()]
        .flatMap((name) => {
          const n = pattern.exec(name)?.[1];
          return n === undefined ? [] : [{ name, n: Number(n) }];
        })
        .sort((a, b) => a.n - b.n)
        .map((x) => x.name),
  };
}

/** `<p:t>` 의 글을 모으고, 문단 끝은 줄바꿈이다. */
function paragraphs(xml: string, p: string): string {
  const token = new RegExp(`<${p}:t(?:\\s[^>]*)?>([^<]*)</${p}:t>|</${p}:p>|<${p}:tab\\s*/>|<${p}:br\\s*/>`, 'g');
  let out = '';
  for (const m of xml.matchAll(token)) out += m[1] !== undefined ? unescapeXml(m[1]) : m[0].includes(':tab') ? '\t' : '\n';
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

const textsIn = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => unescapeXml(m[1]!)).join('');

function sheets(bytes: Uint8Array, limit: number): string {
  const xml = xmlReader(bytes);
  const shared = [...xml.read('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textsIn(m[1]!));
  const names = [...xml.read('xl/workbook.xml').matchAll(/<sheet [^>]*name="([^"]*)"/g)].map((m) => unescapeXml(m[1]!));
  let out = '';
  for (const [i, path] of xml.numbered(/^xl\/worksheets\/sheet(\d+)\.xml$/).entries()) {
    out += `[${names[i] ?? `시트 ${i + 1}`}]\n`;
    for (const row of xml.read(path).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [...row[1]!.matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
        const type = /\bt="(\w+)"/.exec(c[1]!)?.[1];
        const body = c[2] ?? '';
        if (type === 'inlineStr') return textsIn(body);
        const value = /<v>([^<]*)<\/v>/.exec(body)?.[1] ?? '';
        return type === 's' ? (shared[Number(value)] ?? '') : unescapeXml(value);
      });
      out += `${cells.join('\t')}\n`;
      if (out.length > limit) return out;
    }
  }
  return out.trim();
}

/** HWP 5.0 의 문단 글(HWPTAG_PARA_TEXT). */
function hwpParagraph(data: Buffer): string {
  let out = '';
  for (let at = 0; at + 2 <= data.length; at += 2) {
    const code = data.readUInt16LE(at);
    if (code >= 32) out += String.fromCharCode(code);
    else if (code === 10 || code === 13) out += '\n';
    else if (code === 9) out += '\t';
    // 확장·인라인 조판 문자는 8칸을 차지한다(0, 10, 13, 24~31 만 1칸).
    if (code > 0 && code < 24 && code !== 10 && code !== 13) at += 14;
  }
  return out;
}

function hwpText(bytes: Uint8Array, limit: number): string {
  const file = cfbOf(bytes);
  const content = (path: string) => {
    const entry = CFB.find(file, path);
    return entry ? Buffer.from(entry.content as Uint8Array) : undefined;
  };
  const header = content('FileHeader');
  if (!header || header.length < 40) throw new ExtractFailure('broken');
  const flags = header.readUInt32LE(36);
  // 암호(2)와 배포용 문서(4)는 본문이 암호화돼 있다.
  if (flags & 0b110) throw new ExtractFailure('encrypted');
  let out = '';
  for (let n = 0; out.length <= limit; n += 1) {
    let section = content(`/BodyText/Section${n}`);
    if (!section) break;
    if (flags & 1) {
      try {
        section = inflateRawSync(section, { maxOutputLength: ZIP_LIMITS.fileBytes });
      } catch {
        throw new ExtractFailure('broken');
      }
    }
    for (let at = 0; at + 4 <= section.length; ) {
      const head = section.readUInt32LE(at);
      let size = head >>> 20;
      at += 4;
      if (size === 0xfff && at + 4 <= section.length) {
        size = section.readUInt32LE(at);
        at += 4;
      }
      if ((head & 0x3ff) === 67) out += hwpParagraph(section.subarray(at, at + size));
      at += size;
    }
  }
  return out.trim();
}

function plain(bytes: Uint8Array): string {
  if (starts(bytes, 0xff, 0xfe)) return new TextDecoder('utf-16le').decode(bytes);
  return decodeName(bytes);
}

export const capped = (text: string, limit = TEXT_LIMIT): string => (text.length > limit ? `${text.slice(0, limit)}${CUT}` : text);

export function documentText(kind: Kind, bytes: Uint8Array, limit = TEXT_LIMIT): string {
  const text = (() => {
    switch (kind) {
      case 'text':
        return plain(bytes);
      case 'docx':
        return paragraphs(xmlReader(bytes).read('word/document.xml'), 'w');
      case 'pptx': {
        const xml = xmlReader(bytes);
        return xml.numbered(/^ppt\/slides\/slide(\d+)\.xml$/).map((path, i) => `[슬라이드 ${i + 1}]\n${paragraphs(xml.read(path), 'a')}`).join('\n');
      }
      case 'hwpx': {
        const xml = xmlReader(bytes);
        return xml.numbered(/^Contents\/section(\d+)\.xml$/).map((path) => paragraphs(xml.read(path), 'hp')).join('\n');
      }
      case 'xlsx':
        return sheets(bytes, limit);
      case 'hwp':
        return hwpText(bytes, limit);
      default:
        throw new ExtractFailure('unsupported');
    }
  })();
  return capped(text, limit);
}
