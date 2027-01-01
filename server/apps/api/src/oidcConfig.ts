/** 외부 OIDC 발급자 설정(명세 09 §4). `OIDC_PROVIDERS` 의 이름마다 `OIDC_<N>_*` 를 읽는다. */
export interface OidcButton {
  /** `GET /auth/start?provider=<id>`. 모든 발급자를 통틀어 하나다. */
  id: string;
  label: string;
  /** 인가 요청에 더하는 값. */
  params: [string, string][];
  /** 발급자의 로그인 화면 주소 틀. 비면 authorization endpoint 로 바로 보낸다. */
  entry: string | null;
}

export interface OidcProvider {
  name: string;
  /** discovery 의 `issuer` 와 글자 그대로 같아야 한다. */
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** `auth_identities.provider` 에 적는 값. */
  subjectKey: string;
  scope: string;
  buttons: OidcButton[];
  /** 개발용 가짜 발급자만 http 를 쓴다. */
  allowHttp: boolean;
}

export const ENTRY_PLACEHOLDER = '{authorize_path}';
const NAME_RE = /^[a-z0-9_]{1,32}$/;
const RESERVED_SUBJECT_KEYS = ['self', 'password', 'phone'];
const FIXED_PARAMS = ['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'nonce', 'code_challenge', 'code_challenge_method'];

const split = (raw: string | undefined): string[] => (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const duplicate = (values: string[]): string | undefined => values.find((v, i) => values.indexOf(v) !== i);

/** `baseUrl` 은 끝의 `/` 를 뗀 `PUBLIC_BASE_URL`. 빠졌거나 틀리면 키 이름을 말하고 던진다(값은 말하지 않는다). */
export function loadOidcProviders(env: NodeJS.ProcessEnv, baseUrl: string): OidcProvider[] {
  const names = split(env.OIDC_PROVIDERS);
  if (names.length === 0) throw new Error('환경 변수 OIDC_PROVIDERS 가 비어 있다 — .env 에 채운다');
  const providers = names.map((name) => loadProvider(env, name, baseUrl));
  const dupName = duplicate(names);
  if (dupName) throw new Error(`OIDC_PROVIDERS 에 같은 이름이 두 번 있다: ${dupName}`);
  const dupKey = duplicate(providers.map((p) => p.subjectKey));
  if (dupKey) throw new Error(`OIDC_*_SUBJECT_KEY 가 겹친다: ${dupKey}`);
  const dupButton = duplicate(providers.flatMap((p) => p.buttons.map((b) => b.id)));
  if (dupButton) throw new Error(`OIDC_*_BUTTONS 의 id 가 겹친다: ${dupButton}`);
  return providers;
}

function loadProvider(env: NodeJS.ProcessEnv, name: string, baseUrl: string): OidcProvider {
  if (!NAME_RE.test(name)) throw new Error(`OIDC_PROVIDERS 의 이름은 영문 소문자·숫자·_ 만 쓴다: ${name}`);
  const prefix = `OIDC_${name.toUpperCase()}_`;
  const required = (key: string): string => {
    const v = env[prefix + key]?.trim();
    if (!v) throw new Error(`환경 변수 ${prefix}${key} 가 비어 있다 — .env 에 채운다`);
    return v;
  };
  const allowHttp = env[`${prefix}ALLOW_HTTP`] === '1';
  const checkUrl = (value: string, key: string): URL => {
    const url = URL.canParse(value) ? new URL(value) : null;
    if (!url || (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:'))) throw new Error(`${prefix}${key} 는 https 주소여야 한다`);
    return url;
  };

  const issuer = required('ISSUER');
  checkUrl(issuer, 'ISSUER');
  const redirectUri = env[`${prefix}REDIRECT_URI`]?.trim() || `${baseUrl}/auth/callback/${name}`;
  if (!/\/auth\/callback(\/[a-z0-9_]+)?$/.test(URL.canParse(redirectUri) ? new URL(redirectUri).pathname : '')) {
    throw new Error(`${prefix}REDIRECT_URI 의 경로는 /auth/callback 이거나 /auth/callback/<이름> 이어야 한다`);
  }
  const subjectKey = env[`${prefix}SUBJECT_KEY`]?.trim() || name;
  if (RESERVED_SUBJECT_KEYS.includes(subjectKey)) throw new Error(`${prefix}SUBJECT_KEY 에 ${subjectKey} 는 쓸 수 없다`);

  const listed = split(env[`${prefix}BUTTONS`]);
  const buttons = (listed.length > 0 ? listed : [`${name}:${name} 로 계속`]).map((entry): OidcButton => {
    const at = entry.indexOf(':');
    const id = entry.slice(0, at).trim();
    const label = entry.slice(at + 1).trim();
    if (at < 0 || !NAME_RE.test(id) || !label) throw new Error(`${prefix}BUTTONS 는 id:이름표 를 쉼표로 적는다`);
    const buttonPrefix = `${prefix}BUTTON_${id.toUpperCase()}_`;
    const params = [...new URLSearchParams(env[`${buttonPrefix}PARAMS`] ?? '')];
    const fixed = params.find(([k]) => FIXED_PARAMS.includes(k));
    if (fixed) throw new Error(`${buttonPrefix}PARAMS 로 ${fixed[0]} 는 바꿀 수 없다`);
    const template = env[`${buttonPrefix}ENTRY`]?.trim() || null;
    if (template) {
      if (!template.includes(ENTRY_PLACEHOLDER)) throw new Error(`${buttonPrefix}ENTRY 에 ${ENTRY_PLACEHOLDER} 가 없다`);
      checkUrl(template.replace(ENTRY_PLACEHOLDER, ''), `BUTTON_${id.toUpperCase()}_ENTRY`);
    }
    return { id, label, params, entry: template };
  });

  return {
    name,
    issuer,
    clientId: required('CLIENT_ID'),
    clientSecret: required('CLIENT_SECRET'),
    redirectUri,
    subjectKey,
    scope: env[`${prefix}SCOPE`]?.trim() || 'openid profile email',
    buttons,
    allowHttp,
  };
}
