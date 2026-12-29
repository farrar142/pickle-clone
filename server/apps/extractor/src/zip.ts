// zip 읽기와 한도(명세 15 §3.7). 안의 이름은 파일 경로로 쓰지 않고 번호로 다룬다.
import { inflateRawSync } from 'node:zlib';
import { ExtractFailure } from './error.js';

const MB = 1024 * 1024;
/** `ratioFloor` 보다 작게 풀리는 것은 압축률을 보지 않는다(작은 XML 은 100배를 쉽게 넘는다). */
export const ZIP_LIMITS = { totalBytes: 300 * MB, fileBytes: 100 * MB, ratio: 100, ratioFloor: MB, entries: 200 };
export type ZipLimits = typeof ZIP_LIMITS;

export interface ZipEntry {
  name: string;
  method: number;
  packed: Uint8Array;
}

const utf8 = new TextDecoder('utf-8', { fatal: true });
const cp949 = new TextDecoder('euc-kr');
/** 표시가 없어도 UTF-8 로 읽히면 UTF-8 이다(맥에서 만든 zip). */
export function decodeName(bytes: Uint8Array): string {
  try {
    return utf8.decode(bytes);
  } catch {
    return cp949.decode(bytes);
  }
}

const unsafeName = (name: string) => name.startsWith('/') || name.includes('\\') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..');

/** 가운데 목록을 읽는다. 푸는 일은 하지 않는다. */
export function readZip(bytes: Uint8Array): ZipEntry[] {
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = b.length - 22;
  while (end >= 0 && end > b.length - 22 - 65536 && b.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0 || b.readUInt32LE(end) !== 0x06054b50) throw new ExtractFailure('broken');
  const count = b.readUInt16LE(end + 10);
  let at = b.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new ExtractFailure('too_big');
  const out: ZipEntry[] = [];
  let encrypted = false;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > b.length || b.readUInt32LE(at) !== 0x02014b50) throw new ExtractFailure('broken');
    const flags = b.readUInt16LE(at + 8);
    const method = b.readUInt16LE(at + 10);
    const packedSize = b.readUInt32LE(at + 20);
    const nameLength = b.readUInt16LE(at + 28);
    const local = b.readUInt32LE(at + 42);
    const symlink = (b.readUInt32LE(at + 38) >>> 28) === 0xa;
    const name = decodeName(b.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
    if (symlink || unsafeName(name)) throw new ExtractFailure('unsafe');
    if (name.endsWith('/')) continue;
    encrypted ||= (flags & 1) !== 0;
    if (local + 30 > b.length || b.readUInt32LE(local) !== 0x04034b50) throw new ExtractFailure('broken');
    const start = local + 30 + b.readUInt16LE(local + 26) + b.readUInt16LE(local + 28);
    if (start + packedSize > b.length) throw new ExtractFailure('broken');
    out.push({ name, method, packed: b.subarray(start, start + packedSize) });
  }
  if (encrypted) throw new ExtractFailure('encrypted');
  return out;
}

/** 하나를 푼다. 머리에 적힌 크기를 믿지 않고 [max] 에서 멈춘다. */
export function inflate(entry: ZipEntry, max: number, limits: ZipLimits = ZIP_LIMITS): Uint8Array {
  const cap = Math.min(max, limits.fileBytes, Math.max(limits.ratioFloor, entry.packed.byteLength * limits.ratio));
  if (entry.method === 0) {
    if (entry.packed.byteLength > cap) throw new ExtractFailure('too_big');
    return entry.packed;
  }
  if (entry.method !== 8) throw new ExtractFailure('unsupported');
  try {
    // maxOutputLength 는 1 이상이어야 한다.
    const out = inflateRawSync(entry.packed, { maxOutputLength: Math.max(1, cap) });
    if (out.byteLength > cap) throw new ExtractFailure('too_big');
    return out;
  } catch (e) {
    if (e instanceof ExtractFailure) throw e;
    throw new ExtractFailure((e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? 'too_big' : 'broken');
  }
}

/** 전부 풀어 세어 보고 목록을 준다. 푼 것은 바로 버린다. 지원하지 않는 압축법의 파일은 크기를 0 으로 둔다. */
export function listZip(entries: ZipEntry[], limits: ZipLimits = ZIP_LIMITS): Array<{ n: number; name: string; size: number }> {
  if (entries.length > limits.entries) throw new ExtractFailure('too_big');
  let left = limits.totalBytes;
  return entries.map((entry, i) => {
    const size = entry.method === 0 || entry.method === 8 ? inflate(entry, left, limits).byteLength : 0;
    left -= size;
    return { n: i + 1, name: entry.name, size };
  });
}
