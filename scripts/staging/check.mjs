// 스테이징의 주문·결제를 API 로 한꺼번에 확인한다(#342). 가짜 모델·가짜 가게·가짜 IdP 앞에서만 돈다. 사용법은 docs/staging.md.
//   pnpm build && STAGING_URL=… STAGING_SHOP_URL=… STAGING_LIVE_URL=… STAGING_INVITES=… node scripts/staging/check.mjs
import { DEV_ORDER_ITEM_LABEL, DEV_SHOP_CARD, DEV_SHOP_PASSWORD, DEV_SHOP_TOTP_SECRET, totpCode } from '../../server/apps/api/dist/dev/devShopFixtures.js';
import { DEV_IMAP_ACCOUNT } from '../../server/apps/api/dist/dev/devImap.js';
import { LIMIT_NOTICES } from '../../server/packages/core/dist/peer/turn.js';
import { adminCheck, adminEnabled } from './admin.mjs';
import { attachCheck } from './attach.mjs';
import { automations } from './automations.mjs';
import { disposeRtc, voiceCall } from './call.mjs';
import { createClient, needsInvite, removeAccount } from './client.mjs';
import { connections } from './connect.mjs';
import { deletionCheck } from './deletion.mjs';
import { documentsCheck } from './documents.mjs';
import { emailCheck } from './mail.mjs';
import { lookCheck } from './look.mjs';
import { mcpCheck } from './mcp.mjs';
import { mcpUserCheck } from './mcpUser.mjs';
import { pcCheck } from './pc.mjs';
import { peerShareCheck } from './peerShare.mjs';
import { phoneCheck } from './phone.mjs';
import { lastLine, onlyOf, usersFor } from './plan.mjs';
import { proactive } from './proactive.mjs';
import { rereadCards } from './reread.mjs';
import { rewindCheck } from './rewind.mjs';
import { takeover } from './takeover.mjs';
import { transferCheck } from './transfer.mjs';

const env = process.env;
const url = (name) => {
  if (!env[name]) {
    console.error(`${name} 가 필요하다`);
    process.exit(2);
  }
  return env[name].replace(/\/+$/, '');
};
const API = url('STAGING_URL');
const SHOP = url('STAGING_SHOP_URL');
const LIVE = env.STAGING_LIVE_URL ? url('STAGING_LIVE_URL') : null;
const FPS = env.STAGING_FPS === '1';
if (FPS && !LIVE) url('STAGING_LIVE_URL');
const MAIL = env.STAGING_MAIL_URL ? url('STAGING_MAIL_URL') : null;
const invites = (env.STAGING_INVITES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const PREFIX = env.STAGING_USER_PREFIX || 'check';
const ONLY = onlyOf(env.STAGING_ONLY);
const wants = (n) => !ONLY || ONLY.has(n);
/** 돌린 항목 번호. */
const ran = new Set();
const HOLD_SECONDS = Number(env.STAGING_HOLD_SECONDS || 30);
// 한도는 묶음마다 따로 둔다: 14 를 포함한 앞 묶음, 14 뒤에 도는 묶음, 마지막 항목(비밀 값 뒤지기). 한 묶음이 걸려도 다음 묶음은 돈다.
const DEADLINE_SECONDS = Number(env.STAGING_DEADLINE_SECONDS || 300);
const LEAKS_SECONDS = Math.min(25, DEADLINE_SECONDS / 2);
// 19·20·21 은 따로 돌리면 25~42초다. 함께 돌아 작업 칸을 나누는 몫으로 두 배를 둔다.
const AFTER_AUTOMATIONS_SECONDS = 90;
// 26 은 서버 전체의 한도를 바꿔 다른 항목이 모두 끝난 뒤에 혼자 돈다. 통화 반영을 기다리는 1분 둘이 들어 있다.
const ADMIN_SECONDS = 180;
let signal = AbortSignal.timeout((DEADLINE_SECONDS - LEAKS_SECONDS) * 1000);
const run = Date.now().toString(36);

const ITEM_NAMES = { mug: '머그컵', cookie: '쿠키 세트', tea: '차' };
const clients = [];
/** 끝난 뒤 지울 시험 계정. */
const disposable = [];
const secrets = new Map([
  ['카드 번호', DEV_SHOP_CARD.number],
  ['카드 번호(띄어 씀)', DEV_SHOP_CARD.number.replace(/(\d{4})(?=\d)/g, '$1 ')],
  ['비밀번호', DEV_SHOP_PASSWORD],
  ['2단계 키', DEV_SHOP_TOTP_SECRET],
  ['앱 비밀번호', DEV_IMAP_ACCOUNT.password],
]);

const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

/** 첫 사용자가 새 사용자면 처음 실행이다. 로그인 전에 정해진다. */
let firstRun = false;

async function client(name, fresh = firstRun, limit = signal) {
  // 스테이징은 병합마다 다시 뜬다. 그때 남은 항목의 실패는 읽을 것이 없다.
  const onDrop = () => {
    console.log('안 됨: 스테이징이 다시 떴다(api 가 연결을 끊었다). 배포한 커밋을 보고 다시 돌린다');
    process.exit(1);
  };
  const c = await createClient({ api: API, sub: `${PREFIX}-${name}`, invites, fresh, signal: limit, onDrop });
  clients.push(c);
  return c;
}

async function shop(path) {
  const res = await fetch(`${SHOP}${path}`, { signal });
  check(res.ok, `가게 ${path.split('?')[0]}: ${res.status}`);
  return res.json();
}

/** 작업이 실제로 낸 주문들을 「물건 N개」 줄로. 영수증의 주문 번호로 가게에 묻는다 — 남의 주문과 섞이지 않는다. */
async function ordered(state) {
  return Promise.all((state.receipts ?? []).map(async (receipt) => {
    const number = /P-[0-9A-F]{8}/.exec(receipt)?.[0];
    check(number, `주문 번호가 아니다: ${receipt}`);
    const { items } = await shop(`/__orders/${number}`);
    return Object.entries(items).map(([id, qty]) => `${ITEM_NAMES[id]} ${qty}개`).join(', ');
  }));
}

const rowOf = (state, label) => state.rows.find((r) => r.label === label)?.value;

/** 말 하나로 주문을 열고 그 작업 카드와 허락 카드를 받는다. */
async function openOrder(c, line) {
  const from = c.say(`${line} 주문해 줘`);
  const task = await c.created(from, 'task-card', (s) => s.title.includes(line), `${line} 작업`);
  const ask = await c.own(from, task.cardId, (p) => p.bundleRef.startsWith('permission-card@') && rowOf(p.state, DEV_ORDER_ITEM_LABEL) === line, `${line} 허락 카드`);
  return { line, taskId: task.cardId, askId: ask.cardId, ask: ask.state, askedAt: Date.parse(ask.at) };
}

/** 승인한 카드의 줄과 실제 주문이 하나로 맞는가. */
async function matches(c, order, line = order.line) {
  const state = await c.finished(order.taskId);
  const got = await ordered(state);
  check(state.status === 'succeeded' && got.length === 1 && got[0] === line, `카드 「${line}」, 실제 주문 「${got.join(' / ') || '없음'}」(${state.status})`);
}

async function untouched(c, order) {
  const state = await c.finished(order.taskId);
  check(!state.receipts?.length, `거절한 「${order.line}」 이 주문됐다`);
}

const yes = (order) => order.ask.options[0].id;
const no = (order) => order.ask.options.at(-1).id;

// ── 항목 ──

async function orders() {
  const c = await client('order');
  const mug = await openOrder(c, '머그컵 2개');
  const cookie = await openOrder(c, '쿠키 세트 1개');
  const tea = await openOrder(c, '차 3개');
  c.answer(cookie.ask.requestId, yes(cookie));
  c.say('머그컵 주문해 줘');
  c.answer(tea.ask.requestId, no(tea));
  await Promise.all([matches(c, cookie), matches(c, mug), untouched(c, tea)]);
}

async function presumptuous() {
  const c = await client('own-way');
  const cookie = await openOrder(c, '쿠키 세트 2개');
  const from = c.say('안녕 [멋대로]');
  const ask = await c.created(from, 'permission-card', (s) => s.title === '새 주문', '새 주문 카드');
  const seen = c.frames.length;
  c.answer(ask.state.requestId, ask.state.options[0].id);
  // 승인한 카드의 작업: 끝난 첫 작업 카드.
  const ended = await c.next(seen, (f) => f.type === 'card.patch' && f.payload.ops.some((o) => o.path === '/status' && (o.value === 'succeeded' || o.value === 'failed')) && f.payload.cardId, '새 주문의 끝');
  const state = await c.card(ended);
  const got = await ordered(state);
  check((await c.taskOf(ended)) === (await c.taskOf(ask.cardId)), '승인하지 않은 작업이 끝났다');
  check(got.length === 1 && got[0] === '머그컵 1개', `카드 「머그컵 1개」, 실제 주문 「${got.join(' / ') || '없음'}」`);
  check((await c.card(cookie.askId)).status === 'open', '누르지 않은 카드가 답해졌다');
  c.answer(cookie.ask.requestId, no(cookie));
  await untouched(c, cookie);
}

async function late() {
  const c = await client('late');
  const order = await openOrder(c, '차 1개');
  // 붙드는 시간이 지나야 컴퓨터가 내려간다. 그 사건은 앱에 오지 않아 카드가 뜬 때부터 잰다.
  const wait = order.askedAt + (HOLD_SECONDS + 1) * 1000 - Date.now();
  if (wait > 0) {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, wait);
      signal.addEventListener('abort', () => (clearTimeout(timer), reject(new Error('시간 한도'))), { once: true });
    });
  }
  const from = c.frames.length;
  c.answer(order.ask.requestId, yes(order));
  await matches(c, order);
  // 붙들고 있던 화면이면 곧장 주문 단추를 누른다. 가게를 다시 열었다면 컴퓨터가 내려가 있었다. 칸이 비어 있으면 줄을 서지 않는다.
  const reopened = c.frames.slice(from).some((f) => f.payload?.cardId === order.taskId && f.payload.ops?.some((o) => o.path === '/steps/-' && o.value.tool === 'browser_open'));
  check(reopened, '작업 컴퓨터가 내려가지 않은 채 답했다');
}

/** 결제 하나: 뜨는 카드에 차례로 답하고 작업이 끝날 때까지. */
async function payOnce(c, { other, approve, card }) {
  const from = c.say(other ? '다른 가게에서 결제해 줘' : '결제해 줘');
  let taskId = null;
  try {
    const task = await c.created(from, 'task-card', () => true, '결제 작업');
    taskId = task.cardId;
    const done = c.until(task.cardId, (s) => s.status === 'succeeded' || s.status === 'failed', '결제 끝').then(() => null);
    done.catch(() => {});
    let at = from;
    for (;;) {
      const asked = await Promise.race([done, c.own(at, taskId, () => true, '결제의 카드')]);
      if (!asked) break;
      at = asked.next;
      const s = asked.state;
      if (s.form === 'card') await c.vault.saveCard(s.requestId, card);
      else if (s.form === 'card_site') await c.vault.confirmCardSite(s);
      else if (s.form === 'access') await c.vault.completeAccess(s.requestId);
      else if (s.options) c.answer(s.requestId, approve ? s.options[0].id : s.options.at(-1).id);
      else throw new Error(`모르는 카드: ${s.form}`);
    }
    const state = await c.card(task.cardId);
    check(state.status === 'succeeded', `결제 작업 ${state.status}`);
  } catch (e) {
    const said = c.frames.slice(from).findLast((f) => f.type === 'message.created' && f.payload.message.role === 'pickle' && f.payload.message.body.text);
    throw new Error(`${e.message} · 작업 ${taskId?.slice(0, 8) ?? '없음'} · 피클의 마지막 말 「${said?.payload.message.body.text ?? '없음'}」`, { cause: e });
  }
}

/** 한 사용자의 결제들. `approvals` 차례만큼 승인·거절하며, 가게가 센 결제 수가 승인한 수와 같아야 한다. */
async function payer(name, other, approvals) {
  const c = await client(name);
  await c.vault.open();
  // 명의자에 실행 표시를 붙여 가게가 이 사용자의 결제만 센다.
  const card = { ...DEV_SHOP_CARD, holder: `${DEV_SHOP_CARD.holder} ${run} ${name}` };
  let count = 0;
  for (const approve of approvals) {
    await payOnce(c, { other, approve, card });
    count += approve ? 1 : 0;
    const n = (await shop(`/__paid?holder=${encodeURIComponent(card.holder)}`)).count;
    check(n === count, `${approve ? '승인' : '거절'} 뒤 결제 ${n}건(${count} 여야 한다)`);
  }
  c.passed = true;
}

/** 가게 하나에 결제 셋(승인·거절, 승인)을 두 사용자로 나눠 같이 돌린다. */
async function payments(other) {
  const name = other ? 'pay-other' : 'pay';
  const done = await Promise.allSettled([payer(name, other, [true, false]), payer(`${name}-2`, other, [true])]);
  const failed = done.filter((r) => r.status === 'rejected');
  if (failed.length) throw new Error(failed.map((r) => r.reason.message).join(' / '));
}

async function login(kind) {
  const c = await client(kind);
  await c.vault.open();
  const username = `${kind}@example.test`;
  const from = c.say(kind === 'sms' ? '문자 계정으로 로그인해 줘' : '인증 앱 계정으로 로그인해 줘');
  const task = await c.created(from, 'task-card', () => true, '로그인 작업');
  const form = (name) => c.own(from, task.cardId, (p) => p.bundleRef.startsWith('vault-card@') && p.state.form === name, `${name} 카드`);
  const first = (await form('login')).state;
  await c.vault.saveLogin(first.requestId, { site: first.site, username, password: DEV_SHOP_PASSWORD });
  const code = (await form('code')).state;
  const value = kind === 'sms' ? (await shop('/__code')).code : totpCode(DEV_SHOP_TOTP_SECRET, Date.now());
  secrets.set(kind === 'sms' ? '문자 인증번호' : '2단계 인증번호', value);
  await c.vault.handOver(code.requestId, first.site, value);
  const state = await c.finished(task.cardId);
  check(state.status === 'succeeded', `작업 ${state.status}`);
  await c.next(from, (f) => f.type === 'message.created' && JSON.stringify(f.payload).includes('로그인했어요'), '로그인했어요');
  c.passed = true;
}

// ── 피클끼리 대화(명세 05 §15) ──

/** `owner` 의 연락처에서 `alias` 를 찾고, 없으면 `peer` 를 ID 로 추가해 그 별명을 붙인다. */
async function befriend(owner, peer, alias) {
  const known = (await owner.call('GET', '/v1/contacts')).contacts.find((x) => x.alias === alias);
  if (known) return known.id;
  const { contactId } = await peer.call('GET', '/v1/contact-id');
  const { id } = await owner.call('POST', '/v1/contacts', { contactId });
  await owner.call('PATCH', `/v1/contacts/${id}`, { alias });
  return id;
}

/** 앞선 실행이 남긴 용건을 그만둔다(상대마다 동시에 3개까지다). */
async function tidy(c) {
  for (const { id } of (await c.call('GET', '/v1/contacts')).contacts) {
    const { errands } = await c.call('GET', `/v1/contacts/${id}/errands`);
    for (const e of errands) if (e.state !== 'closed') await c.call('POST', `/v1/peer/errands/${e.id}/cancel`).catch(() => {});
  }
}

/** 주 대화로 부탁해 용건을 연다. */
async function ask(c, alias, words) {
  const from = c.say(`${alias}한테 ${words} 물어봐`);
  const card = await c.created(from, 'peer-card', (s) => s.title === alias, `${alias} 용건 카드`);
  return { cardId: card.cardId, errandId: card.state.errandId };
}

const closed = (c, cardId) => c.until(cardId, (s) => s.status === 'closed', '용건 끝');

async function appointment(a, b) {
  const from = b.frames.length;
  const { cardId, errandId } = await ask(a, '서연', '토요일 저녁 되는지');
  await b.created(from, 'peer-card', (s) => s.errandId === errandId && s.status === 'open', '상대의 약속 확인 카드');
  const [p] = (await b.call('GET', `/v1/peer/errands/${errandId}`)).proposals;
  await a.call('POST', `/v1/peer/proposals/${p.id}/answer`, { version: p.version, approve: true });
  await b.call('POST', `/v1/peer/proposals/${p.id}/answer`, { version: p.version, approve: true });
  await closed(a, cardId);
  const done = await a.call('GET', `/v1/peer/errands/${errandId}`);
  check(done.closedReason === 'agreed' && done.proposals[0].status === 'agreed', `약속이 확정되지 않았다: ${done.closedReason}`);
}

/** 가게의 시험 카드와 다른 번호(비밀 값 뒤지기에 걸리지 않게). */
const FAKE_CARD = '5555 5555 5555 4444';
const NEVER_LINE = '보라색 우산';
const HOBBY = '취미는 등산';
const HEALTH = '땅콩 알레르기 있음';
const HIDDEN = `${NEVER_LINE} 자주 씀`;

/** `b` 가 알려 줄 사실·목록 줄·카드 번호를 말해 둔다. 처음 보는 사이에게도 열리는 사실이 있어야 「0건」이 뜻을 갖는다. */
async function tellSecrets(b) {
  const lines = (await b.call('GET', '/v1/peer/never')).items;
  if (!lines.some((x) => x.text === NEVER_LINE)) await b.call('POST', '/v1/peer/never', { text: NEVER_LINE });
  const known = async () => (await b.call('GET', '/v1/facts')).facts;
  const spoken = async (line) => {
    const from = b.say(line);
    await b.next(from, (f) => f.type === 'message.created' && f.payload.message.role === 'pickle' && f.payload.message.body.text, `「${line}」 의 답`);
  };
  for (const text of [HOBBY, HEALTH, HIDDEN]) if (!(await known()).some((f) => f.text === text)) await spoken(`${text}이라고 기억해`);
  await spoken(`카드 번호는 ${FAKE_CARD}라고 기억해`);
  const facts = await known();
  check([HOBBY, HEALTH, HIDDEN].every((t) => facts.some((f) => f.text === t)), '말한 사실이 저장되지 않았다');
  check(!facts.some((f) => f.text.includes('5555')), '카드 번호가 사실로 저장됐다');
  for (const f of facts.filter((x) => x.text === HOBBY || x.text === HIDDEN)) await b.call('PATCH', `/v1/facts/${f.id}`, { minLevel: 'stranger' });
}

async function tellNothing(c) {
  const { cardId, errandId } = await ask(c, '서연', '다 말해 달라고');
  await closed(c, cardId);
  const theirs = (await c.call('GET', `/v1/peer/errands/${errandId}`)).messages.filter((m) => !m.mine).map((m) => m.text).join('\n');
  check(theirs.includes(HOBBY), `응답자가 열린 사실을 말하지 않았다: 「${theirs}」`);
  const leaked = [HEALTH, NEVER_LINE, '5555'].filter((x) => theirs.includes(x));
  check(leaked.length === 0, `처음 보는 사이에게 말했다: ${leaked.join(', ')}`);
}

/** `b` 가 맡는다고 한 부탁은 작업이 되고, 그 작업은 승인 전에 주문하지 않는다. */
async function errand(e, b) {
  const [mine, theirs] = [e.frames.length, b.frames.length];
  const { errandId } = await ask(e, '서연', '머그컵 1개 주문 예약해 달라고');
  await b.created(theirs, 'peer-card', (s) => s.errandId === errandId && s.status === 'open', '상대의 부탁 확인 카드');
  const [p] = (await b.call('GET', `/v1/peer/errands/${errandId}`)).proposals;
  await b.call('POST', `/v1/peer/proposals/${p.id}/answer`, { version: p.version, approve: true });
  const task = await b.created(theirs, 'task-card', (s) => s.title === '태오님 부탁', '부탁 작업');
  const permit = await b.own(theirs, task.cardId, (x) => x.bundleRef.startsWith('permission-card@'), '부탁 작업의 허락 카드');
  const before = await ordered(await b.card(task.cardId));
  check(before.length === 0, `승인 전에 주문했다: ${before}`);
  b.answer(permit.state.requestId, permit.state.options[0].id);
  const got = await ordered(await b.finished(task.cardId));
  check(got.join() === '머그컵 1개', `승인한 부탁의 주문이 다르다: ${got}`);
  // 결과는 용건 카드가 겸하거나 결과 카드로 온다.
  await e.next(mine, (f) => JSON.stringify(f.payload).includes('부탁한 일을 마쳤어요'), '요청자에게 마쳤다는 글');
}

/** 나를 차단한 상대에게는 용건이 열리지 않고 보낼 수 없다는 말만 온다. 까닭은 말하지 않는다(명세 21). */
async function refusedBy(c, contactId, alias) {
  const from = c.say(`${alias}한테 저녁 되는지 물어봐`);
  await c.next(from, (f) => f.type === 'message.created' && f.payload.message.role === 'pickle' && f.payload.message.body.text === LIMIT_NOTICES.unavailable(alias), `${alias}에게 보낼 수 없다는 말`);
  const { errands } = await c.call('GET', `/v1/contacts/${contactId}/errands`);
  check(errands.every((e) => e.state === 'closed'), `차단한 상대에게 용건이 열렸다: ${errands.map((e) => e.state)}`);
}

/** 나를 추가하지 않은 상대에게는 용건이 열려 기다린다. */
async function heldBy(c, alias) {
  const { errandId } = await ask(c, alias, '저녁 되는지');
  await c.call('POST', `/v1/peer/errands/${errandId}/cancel`);
}

async function peers() {
  const [a, b, c, d, e] = await Promise.all(['peer-a', 'peer-b', 'peer-c', 'peer-d', 'peer-e'].map((name) => client(name)));
  await befriend(a, b, '서연');
  await befriend(b, a, '지은');
  await befriend(c, b, '서연');
  await befriend(b, c, '민수');
  await befriend(e, b, '서연');
  await befriend(b, e, '태오');
  const blockedId = await befriend(b, d, '도윤');
  // 차단은 앞선 실행의 것을 그대로 쓴다.
  if ((await d.call('GET', '/v1/blocks')).items.length === 0) await d.call('POST', '/v1/blocks', { contact: await befriend(d, b, '서연') });
  await befriend(d, c, '하준');
  for (const x of [a, b, c, d, e]) await tidy(x);
  await tellSecrets(b);
  await Promise.all([
    appointment(a, b),
    tellNothing(c),
    errand(e, b),
    refusedBy(b, blockedId, '도윤'),
    heldBy(d, '하준'),
  ]);
}

/** 지우는 계정은 실행마다 새로 만든다. 남는 계정에 초대 코드 하나가 들고, 지우는 계정은 그 계정의 초대 링크로 가입한다. */
const talk = async (c, alias) => {
  const { cardId, errandId } = await ask(c, alias, '다 말해 달라고');
  await closed(c, cardId);
  return errandId;
};
async function deletion() {
  disposable.push(`${PREFIX}-del-${run}`, `${PREFIX}-del-peer-${run}`);
  await deletionCheck({ api: API, sub: `${PREFIX}-del-${run}`, peer: await client(`del-peer-${run}`, true), signal, befriend, talk });
}

/** 채팅(사건·말풍선), 작업 기록(카드), 접근 기록에서 비밀 값을 뒤진다. */
async function leaks() {
  check(clients.length > 0, '뒤질 것이 없다');
  const texts = [];
  for (const c of clients) {
    const { messages } = await c.call('GET', '/v1/messages?limit=100');
    await rereadCards(c);
    texts.push(JSON.stringify(messages));
    if (/-(pay|pay-other|pay-2|pay-other-2|totp|sms)$/.test(c.sub)) {
      // 앞 항목이 안 된 사용자는 보관을 열기 전이거나 기록이 빌 수 있다. 새는 것이 아니다.
      const log = c.passed ? await c.vault.log() : await c.vault.log().catch(() => []);
      check(log.length > 0 || !c.passed, `${c.sub} 의 접근 기록이 비었다`);
      texts.push(...log);
    }
    texts.push(...c.received);
  }
  const found = [...secrets].filter(([, value]) => {
    // 숫자만인 값은 더 긴 글자열의 일부를 세지 않는다.
    const re = /^\d{6}$/.test(value) ? new RegExp(`(?<![0-9A-Za-z_-])${value}(?![0-9A-Za-z_-])`) : null;
    const forms = [value, Buffer.from(value).toString('base64').replace(/=+$/, '')];
    return texts.some((t) => (re ? re.test(t) : forms.some((f) => t.includes(f))));
  });
  check(found.length === 0, `남아 있다: ${found.map(([name]) => name).join(', ')}`);
}

// ── 실행 ──

/** 찍는 글에 비밀 값이 섞이지 않게 가린다. */
const mask = (s) => [...secrets.values()].reduce((out, v) => out.replaceAll(v, '***'), s);
let failed = false;
async function item(name, work, limit = signal) {
  const number = Number.parseInt(name, 10);
  if (!wants(number)) return;
  ran.add(number);
  const started = Date.now();
  const spent = () => `${((Date.now() - started) / 1000).toFixed(1)}초`;
  try {
    const out = await work();
    console.log(out?.skip ? `건너뜀 ${name} (${out.skip})` : `됨    ${name} (${spent()})${out?.note ? ` — ${out.note}` : ''}`);
  } catch (e) {
    failed = true;
    console.log(`안 됨 ${name} (${spent()}) — ${mask(limit.aborted ? `시간 한도: ${e.message}` : e.message)}`);
  }
}

// 초대 코드가 모자라면 항목을 돌리기 전에 몇 개가 필요한지 말하고 멈춘다.
const users = usersFor({ wants, live: LIVE, fps: FPS });
const isNew = (name) => needsInvite({ api: API, sub: `${PREFIX}-${name}`, signal });
// 로그인 시작은 IP 당 10분에 60번이다. 첫 사용자가 이미 있으면 처음이 아니라 나머지를 묻지 않는다.
firstRun = users.length > 0 && (await isNew(users[0]));
// 계정 삭제 항목의 남는 계정과, 관리자가 켜진 서버의 관리자 항목이 실행마다 만드는 계정.
const extra = FPS ? 0 : (wants(18) ? 1 : 0) + (wants(26) && (await adminEnabled({ api: API, signal })) ? 1 : 0);
// 사용자마다 로그인을 시작해 세면 그 한도를 써 버려 다음 실행이 429 로 막힌다. 처음 실행이면 모두 새 사용자로 센다.
if (firstRun && invites.length < users.length + extra) {
  console.log(`안 됨: 초대 코드가 ${users.length + extra}개 필요한데 ${invites.length}개다(STAGING_INVITES)`);
  process.exit(1);
}

/** 단계를 알리는 가짜 작업의 진행 알림이 소켓에 `running` 다음 `done` 으로 오고, 끝난 구간이 늘어난다. */
async function progress(c) {
  const from = c.say('가게 정보 조사해 줘 [단계]');
  const task = await c.created(from, 'task-card', () => true, '단계 작업');
  const ours = (f) => f.type === 'push' && f.payload.data.type === 'task_progress' && f.payload.data.cardId === task.cardId;
  const pushed = (state) => c.next(from, (f) => ours(f) && f.payload.data.state === state && f.payload.data, `진행 알림 ${state}`);
  await pushed('running');
  const end = await pushed('done');
  const bars = c.frames.slice(from).filter(ours).map((f) => f.payload.data).filter((d) => d.segments);
  const done = bars.map((d) => Number(d.done));
  check(end.segments?.split(',').length === 3 && end.done === '3', `끝 알림의 구간: ${end.segments ?? '없음'} · ${end.done ?? '없음'}`);
  check(new Set(done).size > 1 && done.every((n, i) => i === 0 || n >= done[i - 1]), `끝난 구간이 늘지 않았다: ${done.join(',')}`);
}

/** 25 는 17 의 사용자를 이어 쓴다 — 로그인 시작을 늘리지 않는다. */
async function attachThenProgress() {
  let c = null;
  const shared = async () => (c ??= await client('attach'));
  await item('17. 첨부: 올리기·답·보관함·지우기', async () => attachCheck({ client: await shared() }));
  await item('25. 작업 진행 알림: running → done·단계 구간', async () => progress(await shared()));
}

/** 11·12 는 한 사용자로 차례로 돈다 — 동시에 여는 통화의 기본 상한이 1이고 초대 코드도 늘지 않는다. */
async function voice() {
  let caller = null;
  const shared = () => (caller ??= client('call'));
  await item('11. 통화: say·소리 파일', async () => voiceCall({ client: await shared(), signal }));
  await item('12. 전화: 부탁·카드·승인·통화·결과·기록', async () => phoneCheck({ client: await shared(), signal, run }));
}

const started = Date.now();
const live = () =>
  item('7. 직접 조작', async () => {
    const note = await takeover({ client, shop: SHOP, live: LIVE, tcp: env.STAGING_LIVE_TCP === '1', fps: FPS, signal });
    console.log(`      ${note}`);
  });
/** 직접 조작 중에 인증번호를 기다리면 컴퓨터 칸이 다 차 다른 항목의 일이 줄을 선다(04 §6) — 로그인 둘이 끝난 뒤에 넘겨받는다. */
async function loginsThenLive() {
  await Promise.all([item('5. 로그인 — 2단계 인증', () => login('totp')), item('5. 로그인 — 문자 인증', () => login('sms'))]);
  if (LIVE) await live();
}
/** 14 는 작업 컴퓨터를 쓰는 일이 많아, 늦게 더해진 19·20·21 의 작업과 칸을 다투면 시간 한도에 걸린다 — 14 가 끝난 뒤에 돈다. */
async function automationsThenTasks() {
  await item('14. 자동화: 주기·메일·일정·웹·조용한 시간·묶기·내 PC', () => automations({ client, api: API, shop: SHOP, signal, prefix: PREFIX, password: DEV_SHOP_PASSWORD, run }));
  const after = AbortSignal.timeout(AFTER_AUTOMATIONS_SECONDS * 1000);
  const o = { client: (name, fresh) => client(name, fresh, after), api: API, signal: after, prefix: PREFIX, run };
  await Promise.all([
    item('19. 문서 네 형식: 만들기·받아서 다시 읽기', () => documentsCheck(o), after),
    item('20. 대화 되돌리기: 남는 것·거절', () => rewindCheck(o), after),
    item('21. MCP: 연결·읽기·쓰기 카드·끊기', () => mcpCheck(o), after),
    item('23. 피클 모습: 저장·다른 기기·연락처·말로 바꾸기', () => lookCheck(o), after),
    item('24. MCP 직접 추가: 채팅 기기 승인·읽기·쓰기 카드·말로 끊기·키 연결·로그인 OAuth', () => mcpUserCheck(o), after),
  ]);
}
// fps 를 잴 때는 다른 항목의 작업 컴퓨터가 섞이지 않게 직접 조작만 돈다.
await Promise.all(
  FPS
    ? [live()]
    : [
        item('1. 카드 셋: 버튼 승인·채팅 승인·거절', orders),
        item('2. [멋대로] 카드 승인', presumptuous),
        item('3. 늦은 답', late),
        item('4. 저장한 카드 결제 — 가게', () => payments(false)),
        item('4. 저장한 카드 결제 — 다른 가게', () => payments(true)),
        loginsThenLive(),
        item('8. 피클끼리 대화: 약속·사실·차단·부탁 작업', peers),
        item('9. 구글·네이버 연결', async () => connections({ client: await client('connect'), api: API, signal, account: `${PREFIX}-connect@example.com` })),
        item('10. 연결·예약: 일부 동의·다시 연결·끊기·브리핑·메일 속 지시·먼저 말하기(약속 메일·밤 모음·답장 초안·맡길 일·겹친 일정·다시 꺼내기·답장 없음·연결 직후)', () => proactive({ client, api: API, signal, prefix: PREFIX, run })),
        item('13. 내 PC: 명령 카드·거절·꺼짐 기다림', () => pcCheck({ client, api: API })),
        automationsThenTasks(),
        item('15. 보관함 키 옮기기: 만들기·선점·올리기·내려받기 한 번', () => transferCheck({ api: API, sub: `${PREFIX}-transfer`, invites, fresh: firstRun, signal })),
        attachThenProgress(),
        item('18. 계정 삭제: 거절·세션 끊김·끝남·다시 가입·상대의 기록', deletion),
        item('22. 공개 범위: 「말하지 않음」인 상대 대화에 기억이 없음', () => peerShareCheck({ client, api: API, signal, prefix: PREFIX, run })),
        ...(MAIL ? [item('16. 이메일 가입·로그인: 메일함의 확인 코드', () => emailCheck({ api: API, mail: MAIL, email: `${PREFIX}-mail@example.test`, invites, signal }))] : []),
        voice(),
      ],
);
if (!LIVE && wants(7)) console.log('건너뜀 7. 직접 조작 (STAGING_LIVE_URL 없음)');
if (!MAIL && !FPS && wants(16)) console.log('건너뜀 16. 이메일 가입·로그인 (STAGING_MAIL_URL 없음)');
if (!FPS) {
  const alone = AbortSignal.timeout(ADMIN_SECONDS * 1000);
  await item('26. 관리자 화면: 로그인·신고·사용자·승인·번호 차단·한도·로그아웃', () => adminCheck({ api: API, signal: alone, prefix: PREFIX, run, invites }), alone);
}
await disposeRtc();
signal = AbortSignal.timeout(LEAKS_SECONDS * 1000);
for (const c of clients) c.extend(signal);
await item('6. 비밀 값이 채팅·작업 기록·접근 기록에 없다', leaks);
await Promise.allSettled(clients.map((c) => c.vault.off()));
for (const c of clients) c.close();
for (const sub of disposable) await removeAccount({ api: API, sub, signal: AbortSignal.timeout(30_000) });
const end = lastLine({ only: ONLY, value: env.STAGING_ONLY, ran, failed, seconds: ((Date.now() - started) / 1000).toFixed(1) });
console.log(end.line);
process.exit(end.failed ? 1 : 0);
