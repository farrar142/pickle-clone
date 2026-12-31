// 입력 대기: `permission_requests` 의 `vault` jsonb 와 `vault-card@1` 의 상태(명세 §8·§10).

export type VaultForm = 'login' | 'code' | 'card' | 'secret' | 'access' | 'card_site' | 'item_site';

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
  /** `forgot` 가운데 아이디를 모른다고 한 것(명세 20 §2). 없으면 비밀번호다. */
  what?: 'username';
  /** 답 없이 닫은 인증번호 카드의 까닭. `yield`: 같은 사용자의 다른 일에 비켰다. `timeout`: 답이 없었다. */
  closedBy?: 'yield' | 'timeout';
  /** `saved` 면 저장한 항목, `ready` 면 맡긴 값의 id. `card_site`·`item_site` 는 처음부터 넣으려는 항목. */
  itemId?: string;
  /** 확인 카드(`card_site`·`item_site`)만. */
  recordId?: string;
  chain?: string[];
  /** `card_site` 만. */
  purchase?: Purchase | null;
  /** `item_site` 만: 로그인을 저장한 사이트. */
  savedSite?: string;
}

/** 다시 묻는 까닭. 정해진 값뿐이고 앱이 문구를 정한다. */
export type VaultAskReason = 'wrong_password' | 'wrong_code';

export interface VaultCardState {
  /** 로그인·인증번호: 맨 위 문서의 호스트가 `site` 와 다를 때만(명세 20 §2). */
  topHost?: string;
  /** 로그인 페이지의 파비콘을 다시 그린 64×64 PNG(base64). 없으면 앱이 글자 원을 그린다. */
  icon?: string;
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
  /** `item_site` 만. */
  savedSite?: string;
}
