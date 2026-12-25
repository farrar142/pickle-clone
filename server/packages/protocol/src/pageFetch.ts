// 브라우저 없이 페이지 글만 받는 `fetcher` 서비스와 worker 사이의 꼴(열한째 조각 명세 §9).

/** `POST /fetch` 의 본문. `client` 는 잦기를 사람별로 세는 불투명한 값이고 바깥 사이트로는 나가지 않는다. */
export interface PageFetchRequest {
  url: string;
  client: string;
}

export type PageFetchReason =
  /** https·443 이 아니거나 사용자 정보가 든 주소 */
  | 'url'
  /** 공인 유니캐스트가 아닌 주소 */
  | 'blocked'
  | 'dns'
  | 'redirects'
  | 'timeout'
  | 'network'
  | 'type'
  | 'size'
  | 'rate'
  | 'busy'
  /** worker 가 `fetcher` 에 닿지 못했다 */
  | 'unavailable';

export type PageFetchResult =
  /** `text` 는 2xx 일 때만 있다. `url` 은 넘겨짚기를 따라간 마지막 주소. */
  | { ok: true; status: number; url: string; contentType: string; text: string; retryAfterSeconds?: number }
  | { ok: false; reason: PageFetchReason; retryAfterSeconds?: number };
