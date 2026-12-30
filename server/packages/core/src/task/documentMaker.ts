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
