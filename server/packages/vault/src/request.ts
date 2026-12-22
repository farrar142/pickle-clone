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
  /** `saved` 면 저장한 항목, `ready` 면 맡긴 값의 id. `card_site` 는 처음부터 카드 항목. */
  itemId?: string;
  /** 아래는 `form='card_site'` 만. */
  recordId?: string;
  chain?: string[];
  purchase?: Purchase | null;
}

export interface VaultCardState {
  requestId: string;
  form: VaultForm;
  site: string | null;
  label: string | null;
  once: boolean;
  status: 'open' | 'done' | 'closed' | 'expired';
  doneText: string | null;
  cardLast4?: string;
  recordId?: string;
  chain?: string[];
  purchase?: Purchase | null;
}
