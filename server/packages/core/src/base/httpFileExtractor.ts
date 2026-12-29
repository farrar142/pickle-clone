// 풀이기 컨테이너를 부르는 `FileExtractor`(명세 15 §3.6). 파일 바이트를 싣고 결과만 받는다.
import { FileFaultError, type ExtractFile, type FileExtractor, type FileFault, type FileProbe } from './fileExtractor.js';

/** 풀이기에서 기다리는 시간(60초)과 여는 시간(60초)보다 길게 기다린다. */
const TIMEOUT_MS = 125_000;

export function httpFileExtractor(baseUrl: string, send: typeof fetch = fetch): FileExtractor {
  async function call(op: string, file: ExtractFile, params: Record<string, number> = {}): Promise<Response> {
    const url = new URL(`/v1/${op}`, baseUrl);
    url.searchParams.set('name', file.name);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    const res = await send(url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file.bytes as Uint8Array<ArrayBuffer>, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.ok) return res;
    if (res.status === 422) throw new FileFaultError(((await res.json()) as { code: FileFault }).code);
    throw new Error(`extractor ${res.status}`);
  }
  const json = async <T>(res: Promise<Response>) => (await (await res).json()) as T;
  const bytes = async (res: Promise<Response>) => new Uint8Array(await (await res).arrayBuffer());
  return {
    probe: (file) => json<FileProbe>(call('probe', file)),
    text: (file, offset, limit) => json<{ text: string; next?: number }>(call('text', file, { offset, limit })),
    list: (zip) => json<Array<{ n: number; name: string; size?: number }>>(call('list', zip)),
    entry: (zip, n) => bytes(call('entry', zip, { n })),
    pages: (pdf, from, to) => bytes(call('pages', pdf, { from, to })),
    image: (file) => bytes(call('image', file)),
  };
}
