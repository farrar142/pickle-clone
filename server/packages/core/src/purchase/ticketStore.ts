import { randomUUID } from 'node:crypto';
import type { TicketKind } from '@pickle/protocol';

/** 티켓 단건 결제를 받는 스토어. 구현이 없는 배포는 구매를 내놓지 않는다. */
export interface TicketStore {
  /** 결제를 시작한다. 바로 끝났으면 `paid`, 사용자가 이어서 해야 하면 `url`. */
  checkout(order: TicketOrder): Promise<{ paid: boolean; url: string | null }>;
  /** 스토어가 보낸 결제·환불 알림을 확인해 푼다. 믿을 수 없으면 null. */
  notification(headers: Record<string, unknown>, body: unknown): Promise<{ orderId: string; type: 'paid' | 'refunded' } | null>;
}

export interface TicketOrder {
  id: string;
  userId: string;
  kind: TicketKind;
  price: number;
}

/** 시험·개발용. 알림은 `secret` 을 실은 것만 받는다. */
export class StubTicketStore implements TicketStore {
  readonly orders: TicketOrder[] = [];
  /** true 면 결제 창 없이 바로 끝난다. */
  instant = true;
  constructor(readonly secret = 'stub') {}

  async checkout(order: TicketOrder) {
    this.orders.push(order);
    return this.instant ? { paid: true, url: null } : { paid: false, url: `https://store.example/checkout/${order.id}` };
  }

  async notification(headers: Record<string, unknown>, body: unknown) {
    const { orderId, type } = (body ?? {}) as { orderId?: unknown; type?: unknown };
    if (headers['x-store-secret'] !== this.secret || typeof orderId !== 'string' || (type !== 'paid' && type !== 'refunded')) return null;
    return { orderId, type } as const;
  }
}

/** `TICKET_STORE_PROVIDER=stub` 은 결제 없이 티켓을 주므로 `STUB_ALLOW=1` 일 때만 켜진다. */
export function ticketStoreFromEnv(env: NodeJS.ProcessEnv): TicketStore | undefined {
  return env.TICKET_STORE_PROVIDER?.trim() === 'stub' && env.STUB_ALLOW === '1' ? new StubTicketStore(randomUUID()) : undefined;
}

export type StorePlatform = 'android' | 'ios';

/** 스토어에 다시 물어 확인한 구매 하나. `ref` 는 스토어에서 그 결제를 가리키는 값이라 한 번만 센다. */
export interface StorePurchase {
  store: 'play' | 'appstore';
  ref: string;
  /** 앱이 구매 창에 실어 보낸 우리 주문 id. 환불 목록처럼 알 수 없으면 null. */
  orderId: string | null;
  kind: TicketKind | null;
  state: 'paid' | 'refunded' | 'pending';
}

/** 스토어에 물어볼 거리. 안드로이드는 구매 토큰과 상품 id, 아이폰은 거래 id 다. */
export interface StoreReceipt {
  receipt: string;
  productId?: string;
  /** 환불 목록에서 확인한다. */
  voided?: boolean;
}

/** 앱 안의 구매 창으로 파는 스토어의 서버 확인. */
export interface AppTicketStore {
  platform: StorePlatform;
  productOf(kind: TicketKind): string;
  /** 스토어에 그런 구매가 없으면 null. 스토어에 닿지 못하면 던진다. */
  check(receipt: StoreReceipt): Promise<StorePurchase | null>;
  /** 티켓을 준 구매를 스토어에 받았다고 알린다. 알리지 않으면 환불되는 스토어만 둔다. */
  acknowledge?(receipt: StoreReceipt): Promise<void>;
  /** 스토어가 보낸 알림에서 다시 확인할 것을 꺼낸다. 이 스토어의 알림이 아니면 null. 알림의 내용은 믿지 않는다. */
  notified(body: unknown): StoreReceipt[] | null;
}
