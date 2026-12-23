// 스테이징의 주문·결제를 API 로 한꺼번에 확인한다(#342). 가짜 모델·가짜 가게·가짜 IdP 앞에서만 돈다. 사용법은 docs/staging.md.
//   pnpm build && STAGING_URL=… STAGING_SHOP_URL=… STAGING_LIVE_URL=… STAGING_INVITES=… node scripts/staging/check.mjs
import { DEV_SHOP_CARD, DEV_SHOP_PASSWORD, DEV_SHOP_TOTP_SECRET, totpCode } from '../../server/apps/api/dist/devShopFixtures.js';
import { createClient, needsInvite } from './client.mjs';
import { takeover } from './takeover.mjs';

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
const invites = (env.STAGING_INVITES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const PREFIX = env.STAGING_USER_PREFIX || 'check';
const HOLD_SECONDS = Number(env.STAGING_HOLD_SECONDS || 30);
// 전체 한도에서 마지막 항목(비밀 값 뒤지기)의 몫을 남긴다. 앞 항목이 한도에 걸려도 뒤지기는 돈다.
const DEADLINE_SECONDS = Number(env.STAGING_DEADLINE_SECONDS || 240);
const LEAKS_SECONDS = Math.min(25, DEADLINE_SECONDS / 2);
let signal = AbortSignal.timeout((DEADLINE_SECONDS - LEAKS_SECONDS) * 1000);
const run = Date.now().toString(36);

const ITEM_NAMES = { mug: '머그컵', cookie: '쿠키 세트', tea: '차' };
const clients = [];
const secrets = new Map([
  ['카드 번호', DEV_SHOP_CARD.number],
  ['카드 번호(띄어 씀)', DEV_SHOP_CARD.number.replace(/(\d{4})(?=\d)/g, '$1 ')],
  ['비밀번호', DEV_SHOP_PASSWORD],
  ['2단계 키', DEV_SHOP_TOTP_SECRET],
]);

const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

async function client(name) {
  // 스테이징은 병합마다 다시 뜬다. 그때 남은 항목의 실패는 읽을 것이 없다.
  const onDrop = () => {
    console.log('안 됨: 스테이징이 다시 떴다(api 가 연결을 끊었다). 배포한 커밋을 보고 다시 돌린다');
    process.exit(1);
  };
  const c = await createClient({ api: API, sub: `${PREFIX}-${name}`, invites, signal, onDrop });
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
  const ask = await c.own(from, task.cardId, (p) => p.bundleRef.startsWith('permission-card@') && rowOf(p.state, '물건') === line, `${line} 허락 카드`);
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
  // 붙들고 있었으면 곧장 running 이다. 다시 줄을 섰다면 컴퓨터가 내려가 있었다.
  const resumed = c.frames.slice(from).some((f) => f.payload?.cardId === order.taskId && f.payload.ops?.some((o) => o.path === '/status' && (o.value === 'queued' || o.value === 'provisioning')));
  check(resumed, '작업 컴퓨터가 내려가지 않은 채 답했다');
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

/** 채팅(사건·말풍선), 작업 기록(카드), 접근 기록에서 비밀 값을 뒤진다. */
async function leaks() {
  check(clients.length > 0, '뒤질 것이 없다');
  const texts = [];
  for (const c of clients) {
    const { messages } = await c.call('GET', '/v1/messages?limit=100');
    for (const f of c.frames) if (f.type === 'card.created') await c.card(f.payload.cardId);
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
async function item(name, work) {
  const started = Date.now();
  const spent = () => `${((Date.now() - started) / 1000).toFixed(1)}초`;
  try {
    await work();
    console.log(`됨    ${name} (${spent()})`);
  } catch (e) {
    failed = true;
    console.log(`안 됨 ${name} (${spent()}) — ${mask(signal.aborted ? `시간 한도: ${e.message}` : e.message)}`);
  }
}

// 초대 코드가 모자라면 항목을 돌리기 전에 몇 개가 필요한지 말하고 멈춘다.
const users = FPS ? ['takeover', 'takeover-busy'] : ['order', 'own-way', 'late', 'pay', 'pay-2', 'pay-other', 'pay-other-2', 'totp', 'sms', ...(LIVE ? ['takeover'] : [])];
if (invites.length < users.length) {
  const fresh = await Promise.all(users.map((name) => needsInvite({ api: API, sub: `${PREFIX}-${name}`, signal })));
  const need = fresh.filter(Boolean).length;
  if (need > invites.length) {
    console.log(`안 됨: 초대 코드가 ${need}개 필요한데 ${invites.length}개다(STAGING_INVITES)`);
    process.exit(1);
  }
}

const started = Date.now();
const live = () =>
  item('7. 직접 조작', async () => {
    const note = await takeover({ client, shop: SHOP, live: LIVE, tcp: env.STAGING_LIVE_TCP === '1', fps: FPS, signal });
    console.log(`      ${note}`);
  });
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
        item('5. 로그인 — 2단계 인증', () => login('totp')),
        item('5. 로그인 — 문자 인증', () => login('sms')),
        ...(LIVE ? [live()] : []),
      ],
);
if (!LIVE) console.log('건너뜀 7. 직접 조작 (STAGING_LIVE_URL 없음)');
signal = AbortSignal.timeout(LEAKS_SECONDS * 1000);
for (const c of clients) c.extend(signal);
await item('6. 비밀 값이 채팅·작업 기록·접근 기록에 없다', leaks);
await Promise.allSettled(clients.map((c) => c.vault.off()));
for (const c of clients) c.close();
console.log(`${failed ? '안 됨' : '됨'}: 모두 ${((Date.now() - started) / 1000).toFixed(1)}초`);
process.exit(failed ? 1 : 0);
