// 로그인 카드가 이름·파비콘을 붙이는 호스트. `schema/fixtures/login-services.json` 과 같다(시험이 본다).
export const LOGIN_SERVICE_HOSTS: ReadonlySet<string> = new Set([
  'accounts.google.com',
  'appleid.apple.com',
  'idmsa.apple.com',
  'login.microsoftonline.com',
  'login.live.com',
  'nid.naver.com',
  'accounts.kakao.com',
  'access.line.me',
  'login.yahoo.com',
  'login.yahoo.co.jp',
  'id.atlassian.com',
  'signin.aws.amazon.com',
  'accounts.spotify.com',
  'login.coupang.com',
  'auth.openai.com',
  'accounts.nintendo.com',
  'login.salesforce.com',
]);

/** 목록의 호스트이고 그 호스트가 맨 위 문서인가. 저장 사이트 규칙처럼 앞의 `www.` 를 뗀다. */
export const isLoginService = (site: string, topHost: string): boolean => site === topHost && LOGIN_SERVICE_HOSTS.has(site.toLowerCase().replace(/^www\./, ''));
