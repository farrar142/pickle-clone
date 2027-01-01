/** 노드가 답하는 `code` 와, 노드에 닿지 못한 `unreachable`. */
export type VaultErrorCode =
  | 'invalid_request'
  | 'unsupported_version'
  | 'bad_challenge'
  | 'bad_signature'
  | 'user_mismatch'
  | 'wrong_node'
  | 'open_failed'
  | 'bad_period'
  | 'not_allowed'
  | 'delegation_absent'
  | 'key_mismatch'
  | 'setting_changed'
  | 'one_time_absent'
  | 'too_large'
  | 'record_invalid'
  | 'account_limit'
  | 'internal'
  | 'timeout'
  | 'not_booted'
  | 'closing'
  | 'log_store_unavailable'
  | 'capacity_unavailable'
  // 연결한 앱의 호출
  | 'definitions_unknown'
  | 'provider_unknown'
  | 'state_unknown'
  | 'exchange_failed'
  | 'refresh_failed'
  | 'provider_unreachable'
  | 'response_withheld'
  | 'outcome_unknown'
  | 'unreachable';

/** 2초 뒤 한 번 더 해 볼 것(명세 §7 표의 「보안 서버를 쓸 수 없다」). 나머지는 그대로 멈춘다. */
const RETRYABLE: ReadonlySet<string> = new Set<VaultErrorCode>(['log_store_unavailable', 'not_booted', 'closing', 'capacity_unavailable', 'unreachable']);

/** 제공자가 이 말로 거절한 갱신은 다시 동의해야 한다. 그 밖의 거절은 잠깐의 것일 수 있다. */
const GONE_GRANT: ReadonlySet<string> = new Set(['invalid_grant', 'invalid_refresh_token', 'token_revoked', 'token_expired']);
export const grantGone = (e: VaultError): boolean => e.code === 'refresh_failed' && GONE_GRANT.has(e.providerError ?? '');

/** 이 답은 요청이 제공자에게 나가기 전에만 온다(값을 쓴 뒤의 것은 `used`). */
const SENT_NOTHING: ReadonlySet<string> = new Set<VaultErrorCode>(['invalid_request', 'not_allowed', 'too_large', 'account_limit', 'not_booted', 'closing', 'log_store_unavailable', 'capacity_unavailable', 'definitions_unknown', 'provider_unreachable']);
export const sentNothing = (e: unknown): boolean => e instanceof VaultError && !e.used && SENT_NOTHING.has(e.code);

/** 문구에 요청·응답 본문을 싣지 않는다. */
export class VaultError extends Error {
  readonly retryable: boolean;
  constructor(
    readonly code: VaultErrorCode,
    /** 값이 담긴 바이트가 노드 밖으로 나가기 시작했는가. */
    readonly used = false,
    /** 토큰 요청에 제공자가 답한 말(`invalid_grant` 등, 노드가 아는 목록의 것). */
    readonly providerError: string | null = null,
  ) {
    super(`vault: ${code}`);
    this.name = 'VaultError';
    this.retryable = RETRYABLE.has(code);
  }
}
