/** 풀이기의 만들기 op(`POST /v1/make`, 명세 18 §3). */
export interface MakeRequest {
  format: string;
  title: string;
  lang: string;
  content: unknown;
}

export type Made = { ok: true; data: Uint8Array } | { ok: false; code: 'too_big' | 'unsupported' | 'failed' };

// 풀이기의 만들기 한도(60초)에 앞 요청을 기다리는 시간을 더한다.
const TIMEOUT_MS = 125_000;

export async function makeFile(url: string, request: MakeRequest, send: typeof fetch = fetch): Promise<Made> {
  try {
    const res = await send(`${url.replace(/\/$/, '')}/v1/make`, { method: 'POST', body: JSON.stringify(request), signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.ok) return { ok: true, data: new Uint8Array(await res.arrayBuffer()) };
    const code = res.status === 422 ? ((await res.json()) as { code?: unknown }).code : null;
    return { ok: false, code: code === 'too_big' || code === 'unsupported' ? code : 'failed' };
  } catch {
    return { ok: false, code: 'failed' };
  }
}

export type Edited =
  | { ok: true; data: Uint8Array }
  | { ok: false; code: 'not_found' | 'many' | 'unsupported'; at: number }
  | { ok: false; code: 'broken' | 'encrypted' | 'too_big' | 'failed' };

/** 풀이기의 고치기 op(`POST /v1/edit`, 명세 21 §10). 바뀐 파일 바이트나 못 한 편집의 차례가 온다. */
export async function editFile(url: string, file: Uint8Array, edits: unknown, send: typeof fetch = fetch): Promise<Edited> {
  try {
    const body = JSON.stringify({ file: Buffer.from(file).toString('base64'), edits });
    const res = await send(`${url.replace(/\/$/, '')}/v1/edit`, { method: 'POST', body, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.ok) {
      if (res.headers.get('content-type')?.startsWith('application/json')) {
        const { failed, at } = (await res.json()) as { failed: 'not_found' | 'many' | 'unsupported'; at: number };
        return { ok: false, code: failed, at };
      }
      return { ok: true, data: new Uint8Array(await res.arrayBuffer()) };
    }
    const code = res.status === 422 ? ((await res.json()) as { code?: unknown }).code : null;
    if (code === 'broken' || code === 'encrypted' || code === 'too_big') return { ok: false, code };
    return code === 'unsafe' || code === 'unsupported' ? { ok: false, code: 'unsupported', at: 0 } : { ok: false, code: 'failed' };
  } catch {
    return { ok: false, code: 'failed' };
  }
}
