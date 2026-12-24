// 입력 대기: `permission_requests` 의 `vault` jsonb 와 `vault-card@1` 의 상태(명세 §8·§10).

export type VaultForm = 'login' | 'code' | 'card' | 'secret' | 'access' | 'card_site';

/** 결제 직전 `vault_fill` 의 `purchase`. 서버가 판단에 쓰지 않는 표시 글. */
export interface Purchase {
  title: string;
  lines: string[];
}

export type VaultRequestResult = 'saved' | 'ready' | 'on' | 'confirmed' | 'forgot' | 'dismissed' | 'expired';

export interface VaultRequestData {
  form: VaultForm;
  site: string | null;
  label: string | null;
  once: boolean;
  /** 답하기 전에는 `null`. */
  result: VaultRequestResult | null;
  /** 답 없이 닫은 인증번호 카드의 까닭. `yield`: 같은 사용자의 다른 일에 비켰다. `timeout`: 답이 없었다. */
  closedBy?: 'yield' | 'timeout';
  /** `saved` 면 저장한 항목, `ready` 면 맡긴 값의 id. `card_site` 는 처음부터 카드 항목. */
  itemId?: string;
  /** 아래는 `form='card_site'` 만. */
  recordId?: string;
  chain?: string[];
  purchase?: Purchase | null;
}

/** 다시 묻는 까닭. 정해진 값뿐이고 앱이 문구를 정한다. */
export type VaultAskReason = 'wrong_password' | 'wrong_code';

export interface VaultCardState {
  requestId: string;
  /** 이 카드를 띄운 작업의 카드. 앱은 끝난 카드 위의 작업 카드를 한 줄로 줄인다. */
  taskCardId?: string;
  form: VaultForm;
  site: string | null;
  label: string | null;
  once: boolean;
  status: 'open' | 'done' | 'closed' | 'expired';
  doneText: string | null;
  reason?: VaultAskReason;
  /** `wrong_password` 면 쓰던 아이디. */
  username?: string;
  /** 인증번호를 보낸 곳. */
  channel?: 'sms' | 'email' | 'app';
  cardLast4?: string;
  recordId?: string;
  chain?: string[];
  purchase?: Purchase | null;
}
