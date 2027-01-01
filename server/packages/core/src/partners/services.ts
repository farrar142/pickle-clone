// 계약한 파트너 서비스의 어댑터(명세 21 §16.11). 주소와 계약 키가 있는 서비스만 있다.
// 카드 값은 어댑터에 넘기지 않는다: 결제는 연결한 계정에 청구하거나 결제 페이지 주소를 받아 브라우저에서 한다.
import { PARTNER_KINDS, type PartnerKind } from '@pickle/protocol';

export interface PartnerItem {
  id: string;
  title: string;
  summary: string;
  /** 원. 결제가 없으면 null. */
  price: number | null;
}

/** 주문 전에 허락 카드에 보이는 것. */
export interface PartnerQuote {
  item: PartnerItem;
  /** 취소·환불 조건. */
  terms: string;
  /** `account` 는 연결한 계정에 청구, `page` 는 결제 페이지 주소를 받는다. 결제가 없으면 null. */
  pay: 'account' | 'page' | null;
  /** 청구하는 계정의 이름. */
  account?: string;
}

export interface PartnerOrder {
  orderId: string;
  /** `pay=page` 일 때의 결제 페이지. */
  payUrl?: string;
}

export interface PartnerResult {
  status: 'pending' | 'done' | 'failed';
  text: string;
}

/** 이번 주문에 필요한 것만 싣는다. */
export interface PartnerRequest {
  itemId: string;
  details: string;
}

/** 서비스가 주문을 받지 않았다(넣어지지 않은 것이 확실하다). */
export class PartnerRejected extends Error {}

export interface PartnerService {
  kind: PartnerKind;
  /** 설정에 적은 서비스 이름. */
  name: string | null;
  search(query: string): Promise<PartnerItem[]>;
  quote(request: PartnerRequest): Promise<PartnerQuote>;
  /** 결제를 승인받은 뒤에만 한 번 부른다. */
  order(request: PartnerRequest, key: string): Promise<PartnerOrder>;
  /** 응답을 못 받은 주문을 `key` 로 찾는다. 없으면 null. */
  lookup(key: string): Promise<PartnerOrder | null>;
  result(orderId: string): Promise<PartnerResult>;
}

const TIMEOUT_MS = 15_000;

/** 계약한 서비스의 HTTP 어댑터: `POST /search`, `POST /quote`, `POST /orders`, `GET /orders?key=`, `GET /orders/{id}`. */
export function httpPartner(kind: PartnerKind, name: string | null, url: string, key: string, send: typeof fetch = fetch): PartnerService {
  const request = (path: string, body?: object, idempotency?: string) =>
    send(`${url.replace(/\/+$/, '')}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { authorization: `Bearer ${key}`, ...(body ? { 'content-type': 'application/json' } : {}), ...(idempotency ? { 'idempotency-key': idempotency } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  const call = async <T>(path: string, body?: object): Promise<T> => {
    const res = await request(path, body);
    if (!res.ok) throw new Error(`partner_${res.status}`);
    return (await res.json()) as T;
  };
  return {
    kind,
    name,
    search: async (query) => (await call<{ items: PartnerItem[] }>('/search', { query })).items,
    quote: (order) => call('/quote', order),
    async order(order, idempotency) {
      const res = await request('/orders', order, idempotency);
      if ([400, 401, 403, 404, 422].includes(res.status)) throw new PartnerRejected(`partner_${res.status}`);
      if (!res.ok) throw new Error(`partner_${res.status}`);
      return (await res.json()) as PartnerOrder;
    },
    async lookup(idempotency) {
      const res = await request(`/orders?key=${encodeURIComponent(idempotency)}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`partner_${res.status}`);
      return (await res.json()) as PartnerOrder;
    },
    result: (orderId) => call(`/orders/${encodeURIComponent(orderId)}`),
  };
}

/** 시험용(`PARTNER_<종류>_URL=stub`). 바깥을 부르지 않고 돈도 나가지 않는다. */
export function stubPartner(kind: PartnerKind): PartnerService {
  const placed = new Map<string, PartnerOrder>();
  // 결제 방식마다 하나는 걸어 볼 수 있게 선물은 결제 페이지, 서명은 결제 없음이다.
  const pay = kind === 'signature' ? null : kind === 'gift' ? 'page' : 'account';
  const item = (id: string, query: string, n: number): PartnerItem => ({ id, title: `(시험용) ${query} ${n}`, summary: '시험용 상품이다', price: pay ? n * 1000 : null });
  return {
    kind,
    name: null,
    search: async (query) => [1, 2].map((n) => item(`${kind}-${n}`, query, n)),
    quote: async ({ itemId }) => ({ item: item(itemId, '상품', Number(itemId.split('-')[1]) || 1), terms: '(시험용) 취소·환불할 것이 없다', pay, ...(pay === 'account' ? { account: '시험용 계정' } : {}) }),
    async order(_request, key) {
      const order = { orderId: `stub-${key}`, ...(pay === 'page' ? { payUrl: `https://pay.example.com/${key}` } : {}) };
      placed.set(key, order);
      return order;
    },
    lookup: async (key) => placed.get(key) ?? null,
    result: async () => ({ status: 'done', text: '(시험용) 결과' }),
  };
}

/** `PARTNER_TRAVEL_URL`·`PARTNER_TRAVEL_KEY` 같은 짝이 있는 종류만. 스텁은 `PARTNER_STUB_ALLOW=1` 인 개발·시험에서만 있다. */
export function loadPartners(env: Record<string, string | undefined>): PartnerService[] {
  return PARTNER_KINDS.flatMap((kind) => {
    const prefix = `PARTNER_${kind.toUpperCase()}`;
    const url = env[`${prefix}_URL`]?.trim();
    const key = env[`${prefix}_KEY`]?.trim();
    if (url === 'stub') return env.PARTNER_STUB_ALLOW === '1' ? [stubPartner(kind)] : [];
    return url && key ? [httpPartner(kind, env[`${prefix}_NAME`]?.trim() || null, url, key)] : [];
  });
}
