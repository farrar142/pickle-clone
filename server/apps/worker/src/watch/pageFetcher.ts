// 페이지 받기 어댑터(열한째 조각 명세 §16). worker 는 바깥 페이지를 직접 받지 않는다.
import type { PageFetchResult } from '@pickle/protocol';

export interface PageFetcher {
  /** `client` 는 잦기를 사람별로 세는 값(사용자 id). 던지지 않는다. */
  fetch(url: string, client: string): Promise<PageFetchResult>;
}

/** `fetcher` 의 전체 시간(15초)보다 길게 기다린다. */
const TIMEOUT_MS = 20_000;

export function httpPageFetcher(baseUrl: string, send: typeof fetch = fetch): PageFetcher {
  return {
    async fetch(url, client) {
      try {
        const res = await send(new URL('/fetch', baseUrl), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ url, client }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) return { ok: false, reason: 'unavailable' };
        return (await res.json()) as PageFetchResult;
      } catch {
        return { ok: false, reason: 'unavailable' };
      }
    },
  };
}

/** `PAGE_FETCHER_URL` 이 없으면 `undefined` — 지켜보기를 만들지 않는다. */
export function pageFetcherOf(env: NodeJS.ProcessEnv): PageFetcher | undefined {
  const url = env.PAGE_FETCHER_URL?.trim();
  return url ? httpPageFetcher(url) : undefined;
}

/** 시험·가짜: 주소마다 정해 둔 답을 주고 부른 것을 남긴다. 없는 주소는 404. */
export class FakePageFetcher implements PageFetcher {
  readonly pages = new Map<string, PageFetchResult>();
  readonly calls: { url: string; client: string }[] = [];

  page(url: string, text: string, contentType = 'text/html') {
    this.pages.set(url, { ok: true, status: 200, url, contentType, text });
  }

  async fetch(url: string, client: string): Promise<PageFetchResult> {
    this.calls.push({ url, client });
    return this.pages.get(url) ?? { ok: true, status: 404, url, contentType: 'text/html', text: '' };
  }
}
