/** 외부 간편결제(명세 21 §9). 카드는 그 서비스가 갖고 있고 번호는 서버에 오지 않는다. 구현이 없으면 화면에 내놓지 않는다. */
export interface PaymentWallet {
  /** 화면에 보이는 서비스 이름. */
  readonly name: string;
  status(userId: string): Promise<{ connected: boolean }>;
  /** 연결을 시작한다. `url` 이 있으면 사용자가 거기서 마친다. */
  connect(userId: string): Promise<{ url: string | null }>;
  /** 결제 한 건의 승인을 받는다. 결제마다 부른다. */
  approve(userId: string, payment: WalletPayment): Promise<'approved' | 'declined' | 'not_connected'>;
}

export interface WalletPayment {
  /** 같은 결제를 두 번 묻지 않는 값. */
  requestId: string;
  title: string;
  lines: string[];
}

/** 시험·개발용. 연결은 메모리에만 있다. */
export class StubPaymentWallet implements PaymentWallet {
  readonly name = '간편결제 스텁';
  readonly asked: (WalletPayment & { userId: string })[] = [];
  /** 다음 승인의 답. */
  answer: 'approved' | 'declined' = 'approved';
  private readonly users = new Set<string>();
  private readonly answered = new Map<string, 'approved' | 'declined'>();

  async status(userId: string) {
    return { connected: this.users.has(userId) };
  }

  async connect(userId: string) {
    this.users.add(userId);
    return { url: null };
  }

  async approve(userId: string, payment: WalletPayment) {
    if (!this.users.has(userId)) return 'not_connected' as const;
    const key = `${userId}:${payment.requestId}`;
    const before = this.answered.get(key);
    if (before) return before;
    this.asked.push({ ...payment, userId });
    this.answered.set(key, this.answer);
    return this.answer;
  }
}
