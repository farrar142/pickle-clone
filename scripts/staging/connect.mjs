// 구글·네이버 연결(명세 06 §4). 가짜 Google·가짜 IMAP 앞에서만 돈다. 가짜 IMAP 계정은 한 사용자만 쓸 수 있어 끝에 끊는다.
import { createHash, randomBytes } from 'node:crypto';
import { DEV_IMAP_ACCOUNT } from '../../server/apps/api/dist/dev/devImap.js';

export const list = async (c) => (await c.call('GET', '/v1/connections')).connections;

/** `from` 뒤의 사건으로 연결이 끝날 때까지: 이어졌으면 null, 아니면 실패 까닭. */
async function settled(c, from, provider) {
  let at = from;
  for (;;) {
    const { frame, next } = await c.next(at, (f, i) => (f.type === 'connection.updated' || (f.type === 'connection.failed' && f.payload.provider === provider)) && { frame: f, next: i + 1 }, `${provider} 연결`);
    if (frame.type === 'connection.failed') return frame.payload.reason;
    if ((await list(c)).some((x) => x.provider === provider && x.status === 'connected')) return null;
    at = next;
  }
}

export async function disconnect(c, query = '') {
  for (const { id } of await list(c)) {
    let at = c.frames.length;
    await c.call('DELETE', `/v1/connections/${id}${query}`);
    while ((await list(c)).some((x) => x.id === id)) at = await c.next(at, (f, i) => f.type === 'connection.updated' && f.payload.connectionId === id && i + 1, '연결 끊기');
  }
}

/** 리다이렉트 하나를 따라간 주소. */
async function redirected(url, signal, what) {
  const res = await fetch(url, { redirect: 'manual', signal }).catch((e) => {
    throw new Error(`${what}에 닿지 않는다: ${e.cause?.code ?? e.message}`);
  });
  const location = res.headers.get('location');
  if (!location) throw new Error(`${what}: ${res.status}`);
  return new URL(location, url);
}

/** 동의 화면을 연다. `allow(grants)` 는 폰이 하듯 그만큼 허용하고 돌아와, 이어졌으면 null 을, 아니면 실패 까닭을 낸다. `origin` 은 가짜 Google 의 주소. */
export async function consent(c, { api, signal, account, connectionId }) {
  const appVerifier = randomBytes(32).toString('base64url');
  const appChallenge = createHash('sha256').update(appVerifier).digest('base64url');
  const screen = new URL((await c.call('POST', '/v1/connections/google/start', { appChallenge, ...(connectionId ? { connectionId } : {}) })).url);
  async function allow(grants = ['mail', 'calendar']) {
    const approve = new URL(`/o/oauth2/approve${screen.search}`, screen);
    for (const [k, v] of [['account', account], ...grants.map((g) => ['grant', g]), ['decision', 'allow']]) approve.searchParams.append(k, v);
    const callback = await redirected(approve, signal, '가짜 Google');
    // 돌아오는 주소는 공개 주소다. 받은 api 주소로 잇는다.
    const back = await redirected(`${api}${callback.pathname}${callback.search}`, signal, '구글 콜백');
    const ticket = back.searchParams.get('t');
    if (!ticket) throw new Error(`구글 콜백: ${back.searchParams.get('error')}`);
    const from = c.frames.length;
    await c.call('POST', '/v1/connections/google/complete', { ticket, appVerifier });
    return settled(c, from, 'google');
  }
  return { origin: screen.origin, allow };
}

/** 동의 화면에서 [grants] 를 허용해 연결한다. `connectionId` 는 「다시 연결」. 가짜 Google 의 주소를 낸다. */
export async function google(c, { grants, ...o }) {
  const { origin, allow } = await consent(c, o);
  const reason = await allow(grants);
  if (reason) throw new Error(`구글 연결 실패: ${reason}`);
  return origin;
}

async function naver(c) {
  const from = c.frames.length;
  await c.vault.connectNaver(DEV_IMAP_ACCOUNT.email, DEV_IMAP_ACCOUNT.password);
  const reason = await settled(c, from, 'naver');
  // `in_use` 는 로그인까지 된 뒤에 난다: 가짜 IMAP 에 닿았다.
  if (reason && reason !== 'in_use') throw new Error(`네이버 연결 실패: ${reason}`);
}

export async function connections({ client: c, api, signal, account }) {
  await c.vault.open();
  await disconnect(c);
  const done = await Promise.allSettled([google(c, { api, signal, account }), naver(c)]);
  await disconnect(c);
  const failed = done.filter((r) => r.status === 'rejected');
  if (failed.length) throw new Error(failed.map((r) => r.reason.message).join(' / '));
}

/** 브리핑이 생기기 전의 사용자로 되돌려 연결하고, worker 가 다시 만들어 채팅에 알리는 것을 기다린다. */
export async function freshBriefing(c, o) {
  const from = c.frames.length;
  await c.call('POST', '/__dev/briefing/forget');
  const origin = await google(c, o);
  await c.next(from, (f) => f.type === 'message.created' && f.payload.message.body.scheduleKind === 'briefing' && f.payload, '브리핑 알림');
  return origin;
}
