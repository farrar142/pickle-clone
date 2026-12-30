import { createHash, randomBytes, randomUUID } from 'node:crypto';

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

/** `invites`(배열)마다, 빌려 간 코드가 쓰이거나 돌아올 때까지의 약속. */
const loans = new WeakMap();

/**
 * 새 기기 하나의 세션(로그인 응답). 처음 보는 사용자면 `invites` 의 코드 하나로 가입한다.
 * `fresh`(처음 실행)면 코드를 먼저 확인해 로그인 시작 한 번으로 끝낸다. 있던 사용자였으면 서버가 코드를 쓰지 않아 `invites` 에 돌려놓는다.
 * api 에서 받은 글은 `received` 에 쌓는다.
 */
export async function openSession({ api, sub, signal, invites, fresh = false, headers, received = [] }) {
  async function post(path, body, extra) {
    const res = await fetch(`${api}${path}`, { method: 'POST', signal, headers: { ...headers, ...extra, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const text = await res.text();
    received.push(text);
    if (!res.ok) throw new Error(`POST ${path}: ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : {};
  }
  const start = (inviteToken) => signIn({ api, sub, signal, inviteToken, headers });

  if (!loans.has(invites)) loans.set(invites, new Set());
  const out = loans.get(invites);
  let held = null;
  /** 쓸 수 있는 코드 하나를 빌려 초대 토큰을 받는다. 남이 빌려 간 코드만 있으면 기다린다. 없으면 null. */
  async function borrow() {
    for (;;) {
      while (invites.length) {
        const code = invites.shift();
        let settle;
        const loan = new Promise((resolve) => (settle = resolve));
        out.add(loan);
        held = { code, done: () => (out.delete(loan), settle()) };
        const token = await post('/v1/invites/check', { code }).then((r) => r.inviteToken, (e) => (/invite_(used|invalid)/.test(e.message) ? null : Promise.reject(e)));
        if (token) return token;
        held.done();
      }
      if (!out.size) return null;
      await Promise.race(out);
    }
  }

  try {
    let inviteToken = fresh ? await borrow() : null;
    let login = await start(inviteToken);
    if (login.error === 'invite_required' && !inviteToken) {
      inviteToken = await borrow();
      if (!inviteToken) throw new Error(`새 사용자 ${sub} 에 쓸 초대 코드가 없다(STAGING_INVITES)`);
      login = await start(inviteToken);
    }
    if (!login.ticket) throw new Error(`로그인 실패: ${login.error}`);
    const session = await post('/v1/auth/ticket/redeem', { ticket: login.ticket, appVerifier: login.verifier, device: { id: randomUUID(), model: 'staging-check', appVersion: '0' } });
    // 만든 계정은 바로 약관에 동의한다. 그래서 약관 단계면 방금 만든 계정이고, 아니면 있던 사용자라 코드가 쓰이지 않았다.
    if (session.user.onboardingStep === 'terms') await post('/v1/onboarding/terms', { termsVersion: '2026-12-21' }, { authorization: `Bearer ${session.accessToken}` });
    else if (held) invites.push(held.code);
    return session;
  } finally {
    held?.done();
  }
}
