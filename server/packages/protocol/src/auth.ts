/** 로그인 방식(명세 09 §3). `GET /v1/auth/methods` 가 켜진 것만 이 순서로 낸다. */
export const LOGIN_METHODS = ['oidc', 'password', 'code'] as const;
export type LoginMethod = (typeof LOGIN_METHODS)[number];

export interface LoginButton {
  /** `GET /auth/start?provider=<id>` 에 그대로 넣는다. */
  id: string;
  label: string;
}

export type AuthMethodInfo =
  | { type: 'oidc'; buttons: LoginButton[] }
  | { type: 'password'; signup: boolean; inviteRequired: boolean }
  | { type: 'code' };

/** `GET /v1/auth/methods` 의 응답. 로그인 없이 부른다. */
export interface AuthMethodsResponse {
  methods: AuthMethodInfo[];
}
