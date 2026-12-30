import { createHash, randomBytes } from 'node:crypto';

/** 가짜 IdP 로 로그인한다. 처음 보는 사용자만 초대 코드를 쓴다. */
export async function signIn({ api, sub, signal, inviteToken, headers }) {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  let url = new URL(`${api}/auth/start?provider=google&app_challenge=${challenge}${inviteToken ? `&invite_token=${encodeURIComponent(inviteToken)}` : ''}`);
  for (let hop = 0; hop < 6; hop++) {
    const res = await fetch(url, { redirect: 'manual', signal, headers });
    const location = res.headers.get('location');
    if (!location) throw new Error(`로그인: ${url.pathname} 가 ${res.status} 로 답했다`);
    url = new URL(location, url);
    if (url.pathname.startsWith('/login/')) url.searchParams.set('sub', sub);
    // 돌아오는 주소는 공개 주소다. 받은 api 주소로 잇는다.
    if (url.pathname === '/auth/callback') url = new URL(`${api}${url.pathname}${url.search}`);
    if (url.pathname === '/app/ticket') return { ticket: url.searchParams.get('t'), error: url.searchParams.get('error'), verifier };
  }
  throw new Error('로그인: 돌아오지 않는다');
}
