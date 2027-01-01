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
