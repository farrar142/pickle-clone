// 시험용 기기 하나: 앱이 하는 호출만 api 에 보낸다. 로그인·온보딩·채팅·카드 답·비밀 보관. 먼저 `pnpm build`.
import { randomBytes, randomUUID } from 'node:crypto';
import { cardSiteBindBytes, itemBindBytes, keyProofBytes } from '../../server/packages/vault/dist/bind.js';
import { b64u, commandEnvelope, deviceKeys, listRequest, openLogBody, openSigned, sealRecord, secretPlaintext, signed, unb64u } from '../../server/packages/vault/dist/testing/index.js';

import { openSession, signIn } from './signIn.mjs';

const DONE = new Set(['succeeded', 'failed']);

/** JSON Patch 의 add·replace·remove 만 적용한다(서버가 내는 것). */
function patch(state, ops) {
  for (const { op, path, value } of ops) {
    const keys = path.split('/').slice(1).map((k) => k.replace(/~1/g, '/').replace(/~0/g, '~'));
    const last = keys.pop();
    const at = keys.reduce((o, k) => o[k], state);
    if (op === 'remove') {
      if (Array.isArray(at)) at.splice(Number(last), 1);
      else delete at[last];
    } else if (Array.isArray(at) && op === 'add') at.splice(last === '-' ? at.length : Number(last), 0, value);
    else at[last] = value;
  }
}

/** 아직 가입하지 않아 초대 코드를 쓸 사용자인가. */
export async function needsInvite(o) {
  return (await signIn(o)).error === 'invite_required';
}

/** 확인이 만든 시험 계정을 지운다. 다시 로그인해 재확인을 채운다. 안 돼도 확인 결과는 바꾸지 않고 경고만 낸다. */
export async function removeAccount({ api, sub, signal, language = null }) {
  try {
    // 초대 코드를 주지 않는다: 없는 계정을 지우려고 새로 만들지 않는다.
    const c = await createClient({ api, sub, invites: [], signal, language });
    try {
      const { pickle } = await c.call('GET', '/v1/me');
      await c.call('DELETE', '/v1/me', { pickleName: pickle?.name });
    } finally {
      c.close();
    }
  } catch (e) {
    console.log(`경고: 시험 계정 ${sub} 을 지우지 못했다: ${e.message}`);
  }
}

/**
 * @param {{ api: string, sub: string, invites: string[], signal: AbortSignal, onDrop?: () => void, session?: object, keep?: boolean, fresh?: boolean }} o
 * `fresh` 는 처음 실행(`openSession`).
 * `session`(로그인 응답)을 주면 가짜 IdP 로 로그인하지 않고 그것을 쓴다.
 * `signal` 이 끊기면 기다리던 것이 모두 던진다(전체 시간 한도). `onDrop` 은 api 가 연결을 끊었을 때.
 */
export async function createClient({ api, sub, invites, signal: first, onDrop, session: given, keep = false, fresh = false, language: firstLanguage = null }) {
  let signal = first;
  let language = firstLanguage;
  /** 앱이 화면 언어를 보내는 것처럼 보내는 헤더. 언어를 정하지 않으면 보내지 않는다. */
  const spoken = () => (language ? { 'accept-language': language } : {});
  /** api 에서 받은 글 전부. 비밀 값이 섞였는지 뒤진다. */
  const received = [];
  let token = null;

  async function call(method, path, body, extra = {}) {
    const res = await fetch(`${api}${path}`, {
      method,
      signal,
      headers: { ...spoken(), ...extra, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    received.push(text);
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : {};
  }

  /** 첨부 하나를 올린다. 서버의 아티팩트를 낸다. */
  async function upload(name, bytes) {
    const path = '/v1/attachments';
    const res = await fetch(`${api}${path}?${new URLSearchParams({ clientId: randomUUID(), name })}`, {
      method: 'POST',
      signal,
      headers: { ...spoken(), authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
      body: bytes,
    });
    const text = await res.text();
    received.push(text);
    if (!res.ok) throw new Error(`POST ${path}: ${res.status} ${text.slice(0, 200)}`);
    return JSON.parse(text);
  }

  /** 파일 본문을 받는다. */
  async function download(path) {
    const res = await fetch(`${api}${path}`, { signal, headers: { ...spoken(), authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`GET ${path}: ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }

  const session = given ?? (await openSession({ api, sub, signal, invites, fresh, headers: spoken(), received }));
  token = session.accessToken;
  const userId = session.user.id;

  /** 다음 요청부터 이 언어로 보낸다. 채팅은 WebSocket 으로 가므로 요청 하나를 먼저 보내 계정의 언어를 바꿔 둔다. */
  async function speak(next) {
    if (next === language) return;
    language = next;
    await call('GET', '/v1/messages?limit=1');
  }

  // ── 사건 ──

  const { lastEventId } = await call('GET', '/v1/messages?limit=1');
  const frames = [];
  const waiters = new Set();
  const wake = () => waiters.forEach((w) => w());
  // Node 의 WebSocket 은 둘째 인자로 헤더를 받는다.
  const ws = new WebSocket(`${api.replace(/^http/, 'ws')}/v1/ws?after=${lastEventId ?? 0}`, { headers: { ...spoken(), authorization: `Bearer ${token}` } });
  let closed = false;
  let closing = false;
  ws.addEventListener('message', (e) => {
    received.push(String(e.data));
    frames.push(JSON.parse(String(e.data)));
    wake();
  });
  ws.addEventListener('close', () => {
    closed = true;
    if (!closing) onDrop?.();
    wake();
  });
  signal.addEventListener('abort', wake);

  /** `from` 번째 뒤에서 `pick` 이 값을 내는 첫 프레임까지 사건으로 기다린다. */
  function next(from, pick, what) {
    let at = from;
    return new Promise((resolve, reject) => {
      const look = () => {
        for (; at < frames.length; at++) {
          const found = pick(frames[at], at);
          if (found !== undefined && found !== null && found !== false) return done(resolve, found);
        }
        if (signal.aborted) done(reject, new Error(`시간 안에 오지 않았다: ${what}`));
        else if (closed) done(reject, new Error(`연결이 끊겼다: ${what}`));
      };
      const done = (finish, value) => {
        waiters.delete(look);
        finish(value);
      };
      waiters.add(look);
      look();
    });
  }
  await next(0, (f) => f.type === 'hello', 'hello');

  const send = (type, payload) => ws.send(JSON.stringify({ type, payload }));
  /** [more] 는 메시지에 더 싣는 것(앱이 서버 브라우저를 쓸 수 있다고 알리는 `browser: 'server'` 등). */
  const say = (text, attachments, more) => {
    const from = frames.length;
    send('message.send', { clientId: randomUUID(), text, ...(attachments?.length ? { attachments } : {}), ...more });
    return from;
  };
  const answer = (requestId, optionId) => send('permission.answer', { requestId, optionId });
  const card = async (cardId) => (await call('GET', `/v1/cards/${cardId}`)).state;

  /** `from` 뒤에 뜬 카드 가운데 맞는 것. */
  const created = (from, bundle, match = () => true, what = bundle) =>
    next(from, (f) => f.type === 'card.created' && f.payload.bundleRef.startsWith(`${bundle}@`) && match(f.payload.state) && { ...f.payload, at: f.ts }, what);

  /** 카드의 지금 상태가 맞을 때까지. 만든 때의 상태에 patch 를 차례로 적용한다. */
  function until(cardId, match, what) {
    let state = null;
    return next(0, (f) => {
      if (f.payload?.cardId !== cardId) return false;
      if (f.type === 'card.created') state = structuredClone(f.payload.state);
      else if (f.type === 'card.patch' && state) patch(state, f.payload.ops);
      else return false;
      return match(state) && structuredClone(state);
    }, what);
  }
  const finished = (cardId) => until(cardId, (s) => DONE.has(s.status), '작업 끝').then(() => card(cardId));

  /** 카드가 속한 작업. */
  async function taskOf(cardId) {
    const { taskId } = await call('GET', `/v1/cards/${cardId}`);
    if (!taskId) throw new Error('api 가 카드의 작업(taskId)을 주지 않는다');
    return taskId;
  }

  /** `from` 뒤에 뜬 요청 카드 가운데 `taskCardId` 의 작업 것. 다른 작업의 카드는 지나친다. */
  async function own(from, taskCardId, match, what) {
    const taskId = await taskOf(taskCardId);
    let at = from;
    for (;;) {
      const found = await next(at, (f, i) => f.type === 'card.created' && !f.payload.bundleRef.startsWith('task-card@') && match(f.payload) && { ...f.payload, at: f.ts, next: i + 1 }, what);
      if ((await taskOf(found.cardId)) === taskId) return found;
      at = found.next;
    }
  }

  // ── 온보딩 ──

  let me = await call('GET', '/v1/me');
  // `session` 을 받은 게 아니면 약관은 `openSession` 이 냈다.
  if (me.onboardingStep === 'terms') await call('POST', '/v1/onboarding/terms', { termsVersion: '2026-12-21' });
  if (['terms', 'profile'].includes(me.onboardingStep)) await call('POST', '/v1/onboarding/profile', { name: '점검', birthDate: '1990-01-01' });
  if (['terms', 'profile', 'pickle_name'].includes(me.onboardingStep)) await call('POST', '/v1/onboarding/pickle-name', { name: '피클' });
  me = await call('GET', '/v1/me');
  if (me.onboardingStep === 'setting') await next(0, (f) => f.type === 'pickle.ready', 'pickle.ready');
  await call('PUT', '/v1/pickle/autonomy', { autonomy: 'ask_irreversible' });

  // 앞선 실행이 남긴 작업은 그만두고(되살아나 카드를 띄운다), 남은 카드는 거절하고 시작한다. `keep` 은 멈춰 둔 작업을 그대로 둔다.
  const { messages: past } = keep ? { messages: [] } : await call('GET', '/v1/messages?limit=100');
  const left = [];
  for (const m of past) {
    if (m.kind === 'card' && m.body.bundleRef.startsWith('task-card@') && !DONE.has((await card(m.body.cardId)).status)) left.push(m.body.cardId);
  }
  if (left.length) {
    say('전부 취소해');
    const ended = (cardId) => next(0, (f) => f.type === 'card.patch' && f.payload.cardId === cardId && f.payload.ops.some((o) => o.path === '/status' && DONE.has(o.value)), '남은 작업 그만두기');
    await Promise.all(left.map(ended));
  }
  const { openCards: still } = keep ? {} : await call('GET', '/v1/messages?limit=1');
  for (const c of still ?? []) {
    if (c.state.form) await call('POST', `/v1/vault/requests/${c.state.requestId}/dismiss`, { reason: 'closed' });
    else if (c.state.options) answer(c.state.requestId, c.state.options.at(-1).id);
    else if (c.state.requestId) await call('POST', `/v1/requests/${c.state.requestId}/takeover/dismiss`, {});
  }

  // ── 비밀 보관 ──

  const keys = deviceKeys(randomBytes(32));
  let setting = null;
  const sign = (bytes) => signed(keys, '', bytes).sig;

  async function node() {
    const { nodes } = await call('GET', '/v1/vault/nodes');
    const document = JSON.parse(unb64u(nodes[0].document).toString());
    const binding = JSON.parse(unb64u(document.binding).toString());
    return { node: binding.sign, sealPk: unb64u(binding.seal) };
  }

  async function command(fields) {
    const to = await node();
    const { challenge } = await call('POST', `/v1/vault/nodes/${to.node}/challenge`, {});
    const envelope = commandEnvelope(keys, to, { v: 4, user_id: userId, node: to.node, challenge, nonce: b64u(randomBytes(16)), sign_pk: b64u(keys.signPk), ...fields });
    const { reply } = await call('POST', `/v1/vault/nodes/${to.node}/commands`, { envelope });
    const said = openSigned(unb64u(to.node), 'pickle.secure.v4.reply\n', reply);
    if (!said.ok) throw new Error(`노드가 거절했다: ${said.code}`);
    setting = said.setting;
  }

  const complete = (requestId, body) => call('POST', `/v1/vault/requests/${requestId}/complete`, body);
  const record = (kind, plaintext) => sealRecord({ userKey: keys.userKey, userId, keyId: keys.keyId, kind, plaintext });
  const logPk = () => b64u(keys.logPk);

  let opened = false;
  const vault = {
    /** 새 키를 올리고 접근을 켠다. 방금 로그인했으므로 앞선 키는 바뀐다(저장한 것은 지워진다). */
    async open() {
      const { challenge } = await call('POST', '/v1/vault/key/challenge', {});
      const pk = { signPk: b64u(keys.signPk), logPk: logPk() };
      await call('POST', '/v1/vault/key', { ...pk, challenge, proof: sign(keyProofBytes({ userId, challenge, ...pk })) });
      opened = true;
      await command({ type: 'set', log_pk: logPk(), user_key: b64u(keys.userKey), seen: setting, days: 30, first_gen: randomBytes(6).readUIntBE(0, 6) + 1 });
    },
    /** 접근을 끈다. 새 키를 올려도 옛 키의 위임은 만료까지 남아 계정마다 8개에서 막힌다(#404). */
    off: () => opened && command({ type: 'off', log_pk: logPk(), name_key: b64u(keys.nameKey), first_gen: randomBytes(6).readUIntBE(0, 6) + 1 }),
    saveCard: (requestId, c) =>
      complete(requestId, { kind: 'card', record: record('vault_card', Buffer.from(JSON.stringify({ number: c.number, cvc: c.cvc }))), card: { last4: c.number.slice(-4), exp: c.expiry, holder: c.holder } }),
    confirmCardSite: (s) => complete(s.requestId, { bind: sign(cardSiteBindBytes({ userId, recordId: s.recordId, chain: s.chain })) }),
    async saveLogin(requestId, o) {
      const item = record('vault_secret', secretPlaintext(o.password, `LOGIN_${randomBytes(4).toString('hex').toUpperCase()}`, [o.site]));
      const bind = sign(itemBindBytes({ userId, recordIds: [item.id], sites: [o.site], allowPlain: false }));
      await complete(requestId, { kind: 'login', site: o.site, username: o.username, record: item, bind });
    },
    /** 인증번호: 접근을 늘리고 노드에 맡긴 뒤 api 에는 id 만 답한다. */
    async handOver(requestId, site, value) {
      const id = b64u(randomBytes(16));
      await command({ type: 'renew', log_pk: logPk(), user_key: b64u(keys.userKey) });
      await command({ type: 'deposit', one_time: { id, name: `ONCE_${randomBytes(4).toString('hex').toUpperCase()}`, sites: [site], value } });
      await complete(requestId, { oneTimeId: id });
    },
    completeAccess: (requestId) => complete(requestId, {}),
    /** 「추가 비밀 정보」에 저장한다. 빈 `sites` 는 「특정 사이트에서만 사용」을 끈 것이다. 저장한 항목의 id. */
    async saveSecret(label, value, sites) {
      // 스위치를 끈 항목의 기록에는 `"any"` 를 적는다. 빈 목록이면 노드가 값을 내주지 않는다(명세 21 §9).
      const item = record('vault_secret', secretPlaintext(value, `SECRET_${randomBytes(4).toString('hex').toUpperCase()}`, sites.length ? sites : 'any'));
      const bind = sign(itemBindBytes({ userId, recordIds: [item.id], sites, allowPlain: false }));
      return (await call('POST', '/v1/vault/items', { kind: 'secret', record: item, label, sites, allowPlain: false, bind })).id;
    },
    /** 앱 비밀번호를 봉해 네이버 메일 연결을 낸다. 로그인은 worker 가 하고 결과는 사건으로 온다. */
    async connectNaver(email, password) {
      const item = record('vault_secret', secretPlaintext(password, `CONN_${randomBytes(4).toString('hex').toUpperCase()}`, ['naver.com']));
      const bind = sign(itemBindBytes({ userId, recordIds: [item.id], sites: ['naver.com'], allowPlain: false }));
      await call('POST', '/v1/connections/naver', { email, record: item, bind });
    },
    /** 접근 기록(실행 기록)을 앱처럼 읽어 푼 글. */
    async log() {
      const { statement } = await call('POST', '/v1/vault/log/list', { request: listRequest(keys, 'e').request });
      const { names } = openSigned(unb64u((await node()).node), 'pickle.secure.v4.statement\n', statement);
      const out = [];
      for (let i = 0; i < names.length; i += 100) {
        const { records } = await call('POST', '/v1/vault/log/records', { family: 'e', names: names.slice(i, i + 100) });
        for (const r of records) if (r.body) out.push(JSON.stringify(openLogBody(keys, unb64u(r.body))));
      }
      return out;
    },
  };

  /** 시간 한도를 새로 준다 — 앞 한도가 끊긴 뒤에도 뒤지기를 돈다. */
  const extend = (next) => {
    signal = next;
    signal.addEventListener('abort', wake);
  };

  return { sub, session, extend, speak, call, upload, download, frames, next, say, answer, card, taskOf, own, created, until, finished, vault, received, close: () => {
    closing = true;
    ws.close();
  } };
}
