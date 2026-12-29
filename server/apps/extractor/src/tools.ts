// PDF 는 poppler, 그림은 ImageMagick 으로 연다. 입력은 임시 폴더에 두고 끝나면 지운다.
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExtractFailure } from './error.js';

const TIMEOUT_MS = 55_000;
const OUTPUT_LIMIT = 16 * 1024 * 1024;

/** 파일 탓이면 ExtractFailure, 우리 탓(시간 초과·메모리 부족으로 죽음·도구 없음)이면 null — 저장하지 않고 다음에 다시 부른다. */
export function toolFailure(error: { killed?: boolean; signal?: unknown; code?: unknown }, stderr: string): ExtractFailure | null {
  if (error.killed || error.signal || error.code === 'ENOENT') return null;
  if (/password|encrypted/i.test(stderr)) return new ExtractFailure('encrypted');
  return new ExtractFailure(/cache resources exhausted|exceeds limit/i.test(stderr) ? 'too_big' : 'broken');
}

function exec(command: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { encoding: 'buffer', timeout: TIMEOUT_MS, killSignal: 'SIGKILL', maxBuffer: OUTPUT_LIMIT }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      reject(toolFailure(error, stderr.toString()) ?? error);
    });
  });
}

async function withFile<T>(bytes: Uint8Array, use: (path: string, dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'x-'));
  try {
    const path = join(dir, 'in');
    await writeFile(path, bytes);
    return await use(path, dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export const pdfPageCount = (bytes: Uint8Array): Promise<number> =>
  withFile(bytes, async (path) => Number(/^Pages:\s+(\d+)/m.exec((await exec('pdfinfo', [path])).toString())?.[1] ?? 0));

export const pdfText = (bytes: Uint8Array): Promise<string> =>
  withFile(bytes, async (path, dir) => {
    const out = join(dir, 'out.txt');
    await exec('pdftotext', ['-enc', 'UTF-8', path, out]);
    // 쪽 나눔 문자는 빈 줄로 바꾼다.
    return (await readFile(out, 'utf8')).replace(/\f/g, '\n').trim();
  });

export const pdfPages = (bytes: Uint8Array, from: number, to: number): Promise<Uint8Array> =>
  withFile(bytes, async (path, dir) => {
    await exec('pdfseparate', ['-f', String(from), '-l', String(to), path, join(dir, 'p-%d.pdf')]);
    const parts = Array.from({ length: to - from + 1 }, (_, i) => join(dir, `p-${from + i}.pdf`));
    const out = join(dir, 'out.pdf');
    await exec('pdfunite', [...parts, out]);
    return readFile(out);
  });

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** 앞머리로 정한 형식만 읽게 한다(ImageMagick 이 내용을 보고 다른 해석기를 고르지 않게). */
export function imageFormat(b: Uint8Array): 'jpeg' | 'png' | 'gif' | 'webp' | 'heic' | null {
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpeg';
  if (ascii(b, 1, 4) === 'PNG') return 'png';
  if (ascii(b, 0, 4) === 'GIF8') return 'gif';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WEBP') return 'webp';
  if (ascii(b, 4, 8) === 'ftyp' && /^(heic|heix|hevc|mif1|msf1|avif)$/.test(ascii(b, 8, 12))) return 'heic';
  return null;
}

export function convertArgs(format: string, path: string, out: string): string[] {
  return [
    '-limit', 'memory', '256MiB', '-limit', 'map', '256MiB', '-limit', 'disk', '300MiB',
    // libjpeg 가 풀 때부터 줄인다: 50MP 사진을 통째로 펼치면 한도를 넘는다.
    ...(format === 'jpeg' ? ['-define', 'jpeg:size=1600x1600'] : []),
    `${format}:${path}[0]`, '-auto-orient', '-resize', '1600x1600>', '-background', 'white', '-flatten', '-strip', '-quality', '80', `jpeg:${out}`,
  ];
}

/** 첫 장을 세워 긴 변 1600px 이하의 JPEG 로. 위치 같은 곁 정보는 지운다. */
export function toJpeg(bytes: Uint8Array): Promise<Uint8Array> {
  const format = imageFormat(bytes);
  if (!format) throw new ExtractFailure('unsupported');
  return withFile(bytes, async (path, dir) => {
    const out = join(dir, 'out.jpg');
    await exec('convert', convertArgs(format, path, out));
    return readFile(out);
  });
}
