// 올린 파일의 형식은 첫 바이트가 정하고, 그다음이 확장자다(명세 15 §3.2).

/** 형식과 크기를 보는 데 모으는 앞부분. JPEG 는 크기 앞에 EXIF·색상 묶음이 올 수 있다. */
export const HEAD_BYTES = 512 * 1024;

export interface Sniffed {
  mime: string;
  /** 그림이고 크기를 읽었으면. */
  pixels: number | null;
}

const BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  hwp: 'application/x-hwp',
  hwpx: 'application/haansofthwpx',
  zip: 'application/zip',
};
const ZIPPED = new Set(['docx', 'xlsx', 'pptx', 'hwpx', 'zip']);
const OTHER = 'application/octet-stream';

const ascii = (b: Buffer, from: number, to: number) => b.toString('latin1', from, to);

function jpegPixels(b: Buffer): number | null {
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1]!;
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    // SOF0~SOF15 가운데 표(DHT·JPG·DAC)가 아닌 것.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return b.readUInt16BE(i + 5) * b.readUInt16BE(i + 7);
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

function webpPixels(b: Buffer): number | null {
  if (b.length < 30) return null;
  const chunk = ascii(b, 12, 16);
  if (chunk === 'VP8X') return (b.readUIntLE(24, 3) + 1) * (b.readUIntLE(27, 3) + 1);
  if (chunk === 'VP8 ') return (b.readUInt16LE(26) & 0x3fff) * (b.readUInt16LE(28) & 0x3fff);
  if (chunk === 'VP8L') {
    const v = b.readUInt32LE(21);
    return ((v & 0x3fff) + 1) * (((v >>> 14) & 0x3fff) + 1);
  }
  return null;
}

/** HEIC 는 `ispe` 상자마다 크기가 있다. 가장 큰 것이 원본이다. */
function heicPixels(b: Buffer): number | null {
  let max: number | null = null;
  for (let at = b.indexOf('ispe'); at >= 0 && at + 16 <= b.length; at = b.indexOf('ispe', at + 4)) max = Math.max(max ?? 0, b.readUInt32BE(at + 8) * b.readUInt32BE(at + 12));
  return max;
}

function image(mime: string, pixels: number | null): Sniffed {
  // 크기를 못 읽는 그림은 그림으로 다루지 않는다.
  return pixels ? { mime, pixels } : { mime: OTHER, pixels: null };
}

export function sniff(head: Buffer, name: string): Sniffed {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  if (head.length > 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return image('image/jpeg', jpegPixels(head));
  if (head.length >= 24 && ascii(head, 0, 8) === '\x89PNG\r\n\x1a\n') return image('image/png', head.readUInt32BE(16) * head.readUInt32BE(20));
  if (head.length >= 10 && /^GIF8[79]a$/.test(ascii(head, 0, 6))) return image('image/gif', head.readUInt16LE(6) * head.readUInt16LE(8));
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return image('image/webp', webpPixels(head));
  if (ascii(head, 4, 8) === 'ftyp') {
    const brand = ascii(head, 8, 12);
    if (/^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(brand)) return image('image/heic', heicPixels(head));
    if (/^M4[AB] $/.test(brand)) return { mime: 'audio/mp4', pixels: null };
    return { mime: brand === 'qt  ' ? 'video/quicktime' : 'video/mp4', pixels: null };
  }
  // Matroska·WebM, AVI.
  if (ascii(head, 0, 4) === '\x1a\x45\xdf\xa3') return { mime: 'video/webm', pixels: null };
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'AVI ') return { mime: 'video/x-msvideo', pixels: null };
  if (ascii(head, 0, 5) === '%PDF-') return { mime: 'application/pdf', pixels: null };
  if (ascii(head, 0, 4) === 'PK\x03\x04') return { mime: ZIPPED.has(ext) ? BY_EXTENSION[ext]! : 'application/zip', pixels: null };
  const mime = BY_EXTENSION[ext];
  // 첫 바이트가 있어야 하는 형식인데 없으면 그 형식이 아니다.
  return { mime: !mime || ext === 'pdf' || ZIPPED.has(ext) ? OTHER : mime, pixels: null };
}
