// 관리자 화면 확인(명세 24): 웹처럼 쿠키로 로그인해 신고 → 사용자 → 승인 → 번호 차단 → 한도 → 로그아웃을 지난다. 스텁만 쓴다.
// 서버의 `ADMIN_USERS` 에 `<접두사>-admin` 의 계정 id 가 있어야 한다. 비었으면 건너뛴다. 바꾼 한도는 되돌리고 시험 계정은 지운다.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { ear, join, loadRtc, within } from './call.mjs';
import { createClient, removeAccount } from './client.mjs';

export const users = ['admin'];

/** 시험 번호. 가짜 전화 상대가 받는 번호와 겹치지 않는다. */
const NUMBER = '02-0000-0098';
const CONCURRENT = 'callMaxConcurrent';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** 저장한 한도가 반영되는 데 걸려도 되는 시간(명세 24). */
const REFLECT_MS = 60_000;

const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

/** 서버에 관리자가 있는가. 없으면 `/admin` 아래의 모든 길이 404 다. */
export async function adminEnabled({ api, signal }) {
  return (await fetch(`${api}/admin`, { signal, redirect: 'manual' })).status !== 404;
}

/** 관리자의 브라우저: 쿠키를 들고 폼을 보낸다. api 의 주소에만 쿠키를 싣는다. */
function browser(api, first) {
  const jar = new Map();
  const b = { jar, signal: first };

  b.send = async (url, init = {}) => {
    const own = String(url).startsWith(`${api}/`);
    const cookie = own ? [...jar].map(([name, value]) => `${name}=${value}`).join('; ') : '';
    const res = await fetch(url, { ...init, redirect: 'manual', signal: b.signal, headers: { ...init.headers, ...(cookie ? { cookie } : {}) } });
    for (const line of own ? res.headers.getSetCookie() : []) {
      const [pair, ...attributes] = line.split(';');
      const at = pair.indexOf('=');
      const [name, value] = [pair.slice(0, at), pair.slice(at + 1)];
      if (!value || attributes.some((a) => /^\s*max-age=0$/i.test(a))) jar.delete(name);
      else jar.set(name, value);
    }
    return res;
  };
  b.form = (path, fields) =>
    b.send(`${api}${path}`, { method: 'POST', headers: { origin: api, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });
  b.get = async (path) => {
    const res = await b.send(`${api}${path}`);
    return { status: res.status, location: res.headers.get('location'), html: await res.text() };
  };
  /** 폼을 보낸다. 저장 뒤의 이동(303)은 따라가 다음 화면을 낸다. */
  b.post = async (path, fields = {}) => {
    const res = await b.form(path, fields);
    const location = res.headers.get('location');
    if (res.status === 303 && location) return { ...(await b.get(location)), location };
    return { status: res.status, location, html: await res.text() };
  };
  /** 폼을 보내고 다음 화면에 `notice` 가 있는지 본다. */
  b.done = async (path, fields, notice) => {
    const page = await b.post(path, fields);
    check(page.status === 200 && page.html.includes(notice), `POST ${path.split('?')[0]}: ${page.status} · 「${notice}」 가 없다`);
    return page;
  };
  return b;
}

/** 로그인 화면의 첫 외부 OIDC 단추로 들어간다. 가짜 IdP 에 `sub` 를 적는다. */
async function adminLogin(b, api, sub) {
  const { html } = await b.get('/admin');
  const provider = /name="provider" value="([^"]+)"/.exec(html)?.[1];
  check(provider, '관리자 로그인 화면에 외부 OIDC 단추가 없다');
  let res = await b.form('/admin/login/oidc', { provider });
  let url = new URL(`${api}/admin/login/oidc`);
  for (let hop = 0; hop < 6; hop++) {
    const location = res.headers.get('location');
    check(location, `관리자 로그인: ${url.pathname} 가 ${res.status} 로 답했다`);
    url = new URL(location, url);
    if (url.pathname.startsWith('/admin')) return `${url.pathname}${url.search}`;
    if (url.pathname.startsWith('/login/')) url.searchParams.set('sub', sub);
    // 돌아오는 주소는 공개 주소다. 받은 api 주소로 잇는다.
    if (url.pathname === '/auth/callback') url = new URL(`${api}${url.pathname}${url.search}`);
    res = await b.send(url);
  }
  throw new Error('관리자 로그인: 돌아오지 않는다');
}

/** 통화를 걸고 방에 들어가 active 까지. */
async function connect(c, signal) {
  const rtc = await loadRtc();
  const from = c.frames.length;
  const { callId, url, token } = await c.call('POST', '/v1/calls');
  const room = new rtc.Room();
  const dropped = new Promise((resolve) => room.on(rtc.RoomEvent.Disconnected, resolve));
  const call = {
    dropped,
    end: async () => {
      await c.call('POST', `/v1/calls/${callId}/end`).catch(() => {});
      await room.disconnect().catch(() => {});
    },
  };
  try {
    await join({ rtc, room, heard: ear(), url, token, signal });
    await within('음성 에이전트(voice)', c.next(from, (f) => f.type === 'call.changed' && f.payload.callId === callId && f.payload.status === 'active', '통화 active'), '통화 active');
  } catch (e) {
    await call.end();
    throw e;
  }
  return call;
}

/** 한도 칸의 지금 모습. `saved` 면 저장한 값, 아니면 환경값·기본값이다. */
async function concurrentLimit(b) {
  const { html } = await b.get('/admin/limits');
  const value = new RegExp(`id="${CONCURRENT}" name="${CONCURRENT}" value="([^"]*)"`).exec(html)?.[1];
  const revision = /name="revision" value="(\d+)"/.exec(html)?.[1];
  check(value !== undefined && revision, '한도 화면에서 동시 통화 칸을 읽지 못했다');
  return { value, revision, saved: html.includes(`name="env-${CONCURRENT}"`) };
}

/** 동시 통화 칸 하나만 보낸다. 없는 칸은 서버가 손대지 않는다. */
async function saveConcurrent(b, change) {
  const now = await concurrentLimit(b);
  const page = await b.post('/admin/limits', { revision: now.revision, [`was-${CONCURRENT}`]: now.value, [CONCURRENT]: now.value, ...change });
  check(page.status === 200 && /저장했어요|바뀐 것이 없어요/.test(page.html), `한도 저장: ${page.status}`);
}

/**
 * @param {{ api: string, signal: AbortSignal, prefix: string, run: string, invites: string[] }} o
 * 초대 코드는 남는 시험 계정(처음 한 번)과 실행마다의 계정 하나에 든다. 나머지 시험 계정은 그 계정의 초대 링크로 가입한다.
 */
export async function adminCheck({ api, signal, prefix, run, invites }) {
  const opened = [];
  const created = [];
  /** 가린 글(긴 숫자)에 걸리지 않게 숫자를 글자로 바꾼 실행 표시. */
  const tag = run.replace(/\d/g, (d) => 'qrstuvwxyz'[d]);
  const open = async (sub, o) => {
    // 정지·삭제로 끊기는 연결이 있어 끊김에 멈추지 않는다.
    const c = await createClient({ api, sub, signal, ...o });
    opened.push(c);
    return c;
  };
  const notes = [];
  const b = browser(api, signal);
  /** 정지한 채로 멈추면 그 시험 계정을 지울 수 없어, 끝에 풀어 준다. */
  let suspended = null;

  try {
    const adminSub = `${prefix}-admin`;
    const admin = await open(adminSub, { invites });
    const adminId = admin.session.user.id;
    if (!(await adminEnabled({ api, signal }))) return { skip: `ADMIN_USERS 가 비어 있다. 켜려면 ${adminSub} 의 계정 id ${adminId} 를 넣고 api 를 다시 띄운다` };

    // 로그인
    const landed = await adminLogin(b, api, adminSub);
    check(landed === '/admin/reports', `${adminSub}(계정 id ${adminId})가 관리자로 들어가지 못했다(${landed}). ADMIN_USERS 에 이 id 를 넣는다`);

    const member = async (name, code) => {
      const sub = `${prefix}-admin-${name}-${run}`;
      created.push(sub);
      return open(sub, { invites: code ? [code] : invites, fresh: true });
    };
    const first = await member('a');
    const link = async () => (await first.call('POST', '/v1/invite-links')).code;
    const second = await member('b', await link());
    let third = await member('c', await link());

    // 신고: 앱이 낸 것이 목록과 상세에 있고 확인함으로 바뀐다.
    const body = `관리자 확인 신고 ${tag}`;
    await second.call('POST', '/v1/reports', { kind: 'other', body });
    const list = (await b.get('/admin/reports')).html;
    const reportId = [...list.matchAll(new RegExp(`href="/admin/reports/(${UUID})[^"]*#report".*?<div class="s one">([^<]*)</div>`, 'gs'))].find((m) => m[2].includes(tag))?.[1];
    check(reportId, '낸 신고가 목록에 없다');
    const detail = (await b.get(`/admin/reports/${reportId}`)).html;
    check(detail.includes(body), '신고 상세에 적은 글이 없다');
    const seen = await b.done(`/admin/reports/${reportId}/seen`, {}, '확인함으로 바꿨어요');
    check(!seen.html.includes(`action="/admin/reports/${reportId}/seen`), '확인한 신고에 확인 단추가 남았다');

    // 사용자: 피클 ID 로 찾기
    const userId = third.session.user.id;
    const { contactId } = await third.call('GET', '/v1/contact-id');
    const found = (await b.get(`/admin/users?q=${encodeURIComponent(contactId)}`)).html;
    check(found.includes(`/admin/users/${userId}`), '피클 ID 로 찾은 결과에 그 사용자가 없다');

    // 대화를 한 번 해 사용량과 말풍선을 만든다.
    const said = `안녕 ${tag}`;
    const from = third.say(said);
    await third.next(from, (f) => f.type === 'message.created' && f.payload.message.role === 'pickle' && f.payload.message.body.text, '피클의 답');

    const usage = () => third.call('GET', '/v1/usage');
    const before = await usage();
    if ((await b.get(`/admin/users/${userId}`)).html.includes(`/admin/users/${userId}/reset`)) {
      await b.done(`/admin/users/${userId}/reset`, {}, '사용량을 0으로 되돌렸어요');
      check((await usage()).percent === 0, '초기화 뒤 사용량이 0이 아니다');
      const grant = { kind: 'full', count: '3', key: randomUUID() };
      await b.done(`/admin/users/${userId}/tickets`, grant, '전체 티켓 3장을 줬어요');
      await b.done(`/admin/users/${userId}/tickets`, grant, '전체 티켓 3장을 줬어요');
      const tickets = (await usage()).tickets;
      check(tickets === before.tickets + 3, `같은 요청을 두 번 보낸 뒤 티켓이 ${before.tickets} → ${tickets} 장이다(3장만 늘어야 한다)`);
    } else notes.push('사용량 한도를 끈 서버라 초기화·티켓은 하지 않았다');

    // 대화 열람: 까닭이 없으면 보이지 않고, 적으면 보인다.
    const refused = await b.post(`/admin/users/${userId}/transcript`, { reason: '  ' });
    check(refused.status === 400 && !refused.html.includes(said), `까닭 없이 대화가 열린다(${refused.status})`);
    const transcript = await b.post(`/admin/users/${userId}/transcript`, { reason: `확인 ${tag}` });
    check(transcript.status === 200 && transcript.html.includes(said), '까닭을 적었는데 말풍선이 없다');

    // 정지와 풀기. 통화가 되는 서버면 통화 중에 정지한다.
    const availability = await third.call('GET', '/v1/calls/availability');
    const calls = availability.enabled;
    if (!calls) notes.push('통화가 꺼진 서버라 통화 중 정지와 동시 통화 한도의 반영은 보지 않았다');
    const held = calls ? await connect(third, signal) : null;
    try {
      await b.done(`/admin/users/${userId}/suspend`, { reason: `확인 정지 ${tag}` }, '정지했어요');
      suspended = userId;
      if (held) await within('통화', held.dropped, '정지한 사용자의 통화가 끊긴다');
      const blocked = await third.call('GET', '/v1/messages?limit=1').then(() => 'ok', (e) => e.message);
      check(blocked.includes(': 403 '), `정지한 사용자의 요청이 막히지 않는다: ${blocked}`);
      await b.done(`/admin/users/${userId}/unsuspend`, {}, '정지를 풀었어요');
      suspended = null;
    } finally {
      await held?.end();
    }
    // 같은 세션으로 다시 쓴다. 연결만 새로 연다.
    third = await open(third.sub, { invites: [], session: third.session });

    // 승인: 후기 링크와 파트너 업체. 가입 대기는 문자 코드가 있어야 만들 수 있어 여기서 승인하지 않는다.
    const approvals = '/admin/approvals?reviews=1000&partners=1000&approved=1000';
    check((await b.get(approvals)).html.includes('가입 대기'), '승인 칸에 가입 대기가 없다');
    const review = `https://example.com/review/${tag}`;
    const ticketsBefore = (await second.call('GET', '/v1/usage')).tickets;
    const submitted = await second.call('POST', '/v1/usage/reviews', { url: review }).then(() => true, (e) => (e.message.includes('usage_disabled') ? false : Promise.reject(e)));
    if (submitted) {
      const page = (await b.get(approvals)).html;
      const reviewId = new RegExp(`${review}</a></div><form method="post" action="/admin/approvals/reviews/(${UUID})`).exec(page)?.[1];
      check(reviewId, '낸 후기가 승인 칸에 없다');
      await b.done(`/admin/approvals/reviews/${reviewId}`, { decision: 'approve' }, '승인하고 티켓을 줬어요');
      check((await second.call('GET', '/v1/usage')).tickets > ticketsBefore, '후기를 승인했는데 티켓이 늘지 않았다');
    }

    const company = `점검 업체 ${tag}`;
    const applied = await fetch(`${api}/partners/apply`, {
      method: 'POST',
      signal,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ name: company, url: `https://example.com/${tag}`, description: '확인용 신청', contact: 'check@example.com', kind: 'travel', method: 'browser' }).toString(),
    });
    check(applied.ok, `업체 신청: ${applied.status}`);
    const listed = async () => (await second.call('GET', '/v1/partners')).partners.some((p) => p.name === company);
    const partnerId = async () => new RegExp(`<b>${company}</b>.*?action="/admin/approvals/partners/(${UUID})`, 's').exec((await b.get(approvals)).html)?.[1];
    const id = await partnerId();
    check(id, '업체 신청이 승인 칸에 없다');
    await b.done(`/admin/approvals/partners/${id}`, { decision: 'approve' }, '승인했어요');
    check(await listed(), '승인한 업체가 앱의 목록에 없다');
    await b.done(`/admin/approvals/partners/${id}`, { decision: 'remove' }, '목록에서 내렸어요');
    check(!(await listed()), '내린 업체가 앱의 목록에 남았다');

    // 번호 차단과 풀기
    if ((await b.get('/admin/phone')).html.includes('action="/admin/phone/block"')) {
      await b.done('/admin/phone/block', { number: NUMBER }, '차단했어요');
      await b.done('/admin/phone/unblock', { number: NUMBER }, '풀었어요');
      await b.done('/admin/phone/unblock', { number: NUMBER }, '차단 목록에 없어요');
    } else notes.push('번호 해시 키가 없는 서버라 번호 차단은 하지 않았다');

    // 한도: 동시 통화 1 → 다른 사용자가 못 걸고, 3 → 세 사람이 모두 연결된다. 끝나면 되돌린다.
    const original = await concurrentLimit(b);
    const ongoing = [];
    try {
      await saveConcurrent(b, { [CONCURRENT]: '1' });
      const saved = await concurrentLimit(b);
      check(saved.saved && saved.value === '1', '저장한 한도가 화면에 남지 않았다');
      if (calls) {
        ongoing.push(await connect(first, signal));
        const deadline = Date.now() + REFLECT_MS;
        for (;;) {
          const made = await second.call('POST', '/v1/calls').then(
            (r) => r,
            (e) => (e.message.includes('calls_busy') ? null : Promise.reject(e)),
          );
          if (!made) break;
          await second.call('POST', `/v1/calls/${made.callId}/end`);
          check(Date.now() < deadline, '저장한 지 1분이 지나도 동시 통화 한도 1이 반영되지 않는다');
          await sleep(5000, undefined, { signal });
        }
        await saveConcurrent(b, { [CONCURRENT]: '3' });
        const until = Date.now() + REFLECT_MS;
        for (const c of [second, third]) {
          for (;;) {
            const call = await connect(c, signal).catch((e) => (e.message.includes('calls_busy') && Date.now() < until ? null : Promise.reject(e)));
            if (call) {
              ongoing.push(call);
              break;
            }
            await sleep(5000, undefined, { signal });
          }
        }
      }
    } finally {
      await Promise.all(ongoing.map((call) => call.end()));
      // 항목의 시간 한도가 지난 뒤에도 한도는 되돌린다.
      b.signal = AbortSignal.timeout(30_000);
      await saveConcurrent(b, original.saved ? { [CONCURRENT]: original.value } : { [`env-${CONCURRENT}`]: '1' });
      b.signal = signal;
    }
    const restored = await concurrentLimit(b);
    check(restored.saved === original.saved && restored.value === original.value, `동시 통화 한도를 되돌리지 못했다: ${original.value || '제한 없음'} → ${restored.value || '제한 없음'}`);

    // 로그아웃 뒤에는 예전 쿠키로 열리지 않는다.
    const old = new Map(b.jar);
    const out = await b.form('/admin/logout', {});
    check(out.status === 303 && out.headers.get('location') === '/admin', `로그아웃: ${out.status}`);
    for (const [name, value] of old) b.jar.set(name, value);
    const again = await b.get('/admin/reports');
    check(again.status === 303 && again.location === '/admin', `로그아웃한 쿠키로 관리자 화면이 열린다(${again.status})`);
    return { note: notes.join(' · ') };
  } finally {
    if (suspended) {
      b.signal = AbortSignal.timeout(30_000);
      await b.post(`/admin/users/${suspended}/unsuspend`).catch((e) => console.log(`경고: 시험 계정의 정지를 풀지 못했다: ${e.message}`));
    }
    for (const c of opened) c.close();
    for (const sub of created) await removeAccount({ api, sub, signal: AbortSignal.timeout(30_000) });
  }
}
