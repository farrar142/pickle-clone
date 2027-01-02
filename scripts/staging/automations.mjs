// 자동화의 확인(명세 11 §17). 가짜 Google·가짜 가게·가짜 모델 앞에서만 돈다. 지켜보기는 fetcher 의 `FETCH_ALLOW_HOSTS` 가 가짜 가게여야 한다. 시각은 `/__dev/automations/{id}/due` 로 당긴다.
import { CARD_ABOVE_TEXT } from '../../server/packages/core/dist/connect/reconnect.js';
import { heldPushTitle } from '../../server/packages/core/dist/automation/notices.js';
import { disconnect, google } from './connect.mjs';

const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

const PUSH_TITLE = '자동화 알림이 있어요';
// 글은 서버가 만드는 함수로 만든다. 따로 적으면 문구가 바뀔 때 시간 한도까지 멈춘다.
const HELD_PUSH = new RegExp(`^${heldPushTitle('\\d+')}$`);
/** 하루 알림이 이만큼을 넘으면 묶인다(명세 11 §11). */
const DAILY_NOTICES = 20;

const list = async (c) => (await c.call('GET', '/v1/automations')).automations;
const runsOf = async (c, id) => (await c.call('GET', `/v1/automations/${id}/runs`)).runs;
const due = (c, id) => c.call('POST', `/__dev/automations/${id}/due`);
/** 끝나는 때를 지금으로 당긴다. */
const endNow = (c, id) => c.call('POST', `/__dev/automations/${id}/due`, { end: true });

const forget = (c) => c.call('POST', '/__dev/automations/forget');

/** 앞선 실행이 남긴 자동화와 하루 한도의 셈을 지운다. */
async function fresh(c) {
  await forget(c);
  for (const { id } of await list(c)) await c.call('DELETE', `/v1/automations/${id}`);
}

/** 사건이 없는 상태(첫 확인 끝·신호 기록)가 맞을 때까지 다시 읽는다. */
async function eventually(signal, what, look) {
  for (;;) {
    const found = await look();
    if (found) return found;
    check(!signal.aborted, `시간 안에 되지 않았다: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const bubbleOf = (f) => (f.type === 'message.created' ? f.payload.message.body : null);
const bubble = (c, from, match, what) => c.next(from, (f) => bubbleOf(f) && match(bubbleOf(f)) && bubbleOf(f), what);
/** `from` 뒤에 온 그 자동화의 알림 말풍선. */
const noticesOf = (c, from, id) => c.frames.slice(from).map(bubbleOf).filter((b) => b && b.automationId === id && !b.automationCard);
const pushOf = (c, from, id, what) => c.next(from, (f) => f.type === 'push' && f.payload.data.scheduleId === id && f.payload.data, what);

/** 채팅으로 만들고 「만든 말풍선」을 받는다. `since` 는 부탁하기 전 위치다. 첫 확인의 말은 만들자마자 올 수 있어 여기서부터 찾는다. */
async function make(c, line, kind) {
  const since = c.say(line);
  const made = await bubble(c, since, (b) => b.automationCard === 'made', `「${line}」 만든 말풍선`);
  const found = (await list(c)).find((a) => a.id === made.automationId);
  check(found && found.triggerType === kind && found.state === 'on', `「${line}」 이 ${kind} 자동화가 아니다: ${found?.triggerType} ${found?.state}`);
  return { ...found, since };
}

const checked = (c, id, signal) => eventually(signal, '첫 확인', async () => (await list(c)).some((a) => a.id === id && !a.checking));

/** 평일·몇 시간마다를 채팅으로 만들고 당겨 알림을 받고, 말로 멈추고 고치고 지운다. */
async function cycle(c, run) {
  const weekly = await make(c, `평일마다 9시에 ${run} 할 일 알려 줘`, 'cycle');
  check(weekly.cycle.every === 'weekdays' && weekly.cycle.time === '09:00', `평일 9시가 아니다: ${weekly.condition}`);
  const hourly = await make(c, `2시간마다 ${run} 물 마시라고 알려 줘`, 'cycle');
  for (const a of [weekly, hourly]) {
    const from = c.frames.length;
    await due(c, a.id);
    await Promise.all([bubble(c, from, (b) => b.automationId === a.id, `「${a.title}」 알림`), pushOf(c, from, a.id, `「${a.title}」 폰 알림`)]);
  }

  // 평일 1번 + 2시간마다 12번 위의 3시간마다 8번은 하루 20번을 넘는다. 서버가 까닭을 말한다(명세 11 §6).
  const over = c.say(`3시간마다 ${run} 눈 쉬라고 알려 줘`);
  await bubble(c, over, (b) => !b.automationId && /하루 20번까지예요/.test(b.text), '주기 한도의 말');
  check((await list(c)).length === 2, '한도를 넘은 자동화가 만들어졌다');

  const now = async () => (await list(c)).find((a) => a.id === hourly.id);
  const told = async (line, match) => {
    const from = c.say(`「${hourly.title}」 ${line}`);
    await bubble(c, from, (b) => !b.automationId && match.test(b.text), `「${line}」 답`);
  };
  await told('자동화 멈춰', /멈췄어요/);
  check((await now()).state === 'paused', '멈추지 않았다');
  await told('자동화 다시 켜', /고쳤어요/);
  await told('자동화를 3시간마다로 바꿔', /고쳤어요/);
  const changed = await now();
  check(changed.state === 'on' && changed.cycle.hours === 3, `3시간마다가 아니다: ${changed.state} ${changed.condition}`);
  await told('자동화 지워', /지웠어요/);
  check(!(await now()), '지워지지 않았다');
  await fresh(c);
}

/** 지금 [hour] 시인 시간대. `Etc/GMT` 는 부호가 거꾸로다. */
function zoneAt(hour) {
  let offset = (hour - new Date().getUTCHours() + 24) % 24;
  if (offset > 12) offset -= 24;
  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
}
const moveTo = (c, zone) => c.call('GET', '/v1/automations', undefined, { 'x-time-zone': zone });

/** 밤이면 말풍선만 내고 모았다가, 낮이 되면 알림 하나로 보낸다. */
export async function night(c, run, signal) {
  const a = await make(c, `4시간마다 ${run} 밤 확인 알려 줘`, 'cycle');
  await moveTo(c, zoneAt(2));
  const from = c.frames.length;
  await due(c, a.id);
  await bubble(c, from, (b) => b.automationId === a.id, '밤의 말풍선');
  // 알림 관문은 말풍선 뒤에 돈다. 모인 것을 본 뒤에 낮으로 바꾼다.
  await eventually(signal, '밤의 알림 모으기', async () => (await c.call('POST', '/__dev/proactive/check')).held > 0);
  const morning = c.frames.length;
  await moveTo(c, zoneAt(13));
  await c.next(morning, (f) => f.type === 'push' && HELD_PUSH.test(f.payload.data.title), '아침의 모음 알림');
  check(!c.frames.slice(from).some((f) => f.type === 'push' && f.payload.data.scheduleId === a.id && f.payload.data.title === PUSH_TITLE), '밤에 폰이 울렸다');
  await fresh(c);
}

/** 하루 20번을 넘은 것은 말풍선 없이 묶음을 기다린다. 묶음 말풍선은 다음 시에 나가 여기서 보지 않는다. */
async function bundle(c, run, signal) {
  // 앞 단계의 알림은 다른 날짜로 셀 수 있어 여기서부터 센다.
  await moveTo(c, zoneAt(13));
  await forget(c);
  // 채팅은 1분에 20번까지라 자동화를 적게 만들고 여러 번 당긴다.
  const made = [];
  for (let k = 1; k <= 6; k++) made.push(await make(c, `12시간마다 ${run} 묶음 ${k} 알려 줘`, 'cycle'));
  const from = c.frames.length;
  let all = [];
  for (let round = 1; round <= 4; round++) {
    await Promise.all(made.map((a) => due(c, a.id)));
    all = await eventually(signal, `${round}번째 신호`, async () => {
      const runs = await Promise.all(made.map((a) => runsOf(c, a.id)));
      return runs.every((r) => r.length >= round && r.every((x) => x.status !== 'new')) && runs.flat();
    });
  }
  const held = all.filter((r) => r.status === 'held').length;
  check(held === all.length - DAILY_NOTICES, `신호 ${all.length}개 가운데 묶인 것이 ${held}개다`);
  await bubble(c, from, (b) => !b.automationId && /20번을 넘었어요/.test(b.text), '묶기 시작 말풍선');
  await eventually(signal, `말풍선 ${DAILY_NOTICES}개`, () => made.flatMap((a) => noticesOf(c, from, a.id)).length === DAILY_NOTICES);
  await fresh(c);
}

/** 바깥 신호가 시작한 작업은 끝나되 내 PC 를 받지 못한다(가짜 모델이 받은 도구를 보고 답한다). */
async function withoutPc(c, from, what) {
  const task = await c.created(from, 'task-card', () => true, `${what} 작업`);
  await c.finished(task.cardId);
  await c.next(from, (f) => f.type === 'message.created' && JSON.stringify(f.payload).includes('PC 를 쓸 수 없어요'), `${what}이 시작한 작업의 답`);
}

/** 가짜 메일이 와서 알림·일정 카드·작업, 일정이 생기고 취소되면 알림. */
async function connected(c, { api, signal, account, run }) {
  await c.vault.open();
  await disconnect(c);
  await fresh(c);
  // 연결 전에 한 부탁은 연결 카드를 띄우고, 연결하면 만든다(명세 11 §4).
  const line = `가게${run} 메일이 오면 알려 줘`;
  const asked = c.say(line);
  // 앞선 실행이 연결하지 못해 남긴 열린 카드가 있으면 서버는 새 카드 대신 그 카드를 가리킨다. 그 카드에 맡긴 옛 부탁도 연결하면 만들어진다.
  await c.next(asked, (f) => (f.type === 'card.created' && f.payload.bundleRef.startsWith('connect-card@')) || bubbleOf(f)?.text === CARD_ABOVE_TEXT, '연결 카드');
  check((await list(c)).length === 0, '연결 전에 자동화가 만들어졌다');
  const origin = await google(c, { api, signal, account });
  const mail = await eventually(signal, '연결 뒤의 메일 자동화', async () => (await list(c)).find((a) => a.triggerType === 'mail' && a.state === 'on' && JSON.stringify(a).includes(`가게${run}`)));
  await bubble(c, asked, (b) => b.automationCard === 'made' && b.automationId === mail.id, '연결 뒤의 만든 말풍선');
  const put = async (path, body) => {
    const res = await fetch(`${origin}${path}`, { method: 'POST', signal, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    check(res.ok, `가짜 Google ${path}: ${res.status}`);
  };

  const card = await make(c, `예약처${run} 메일이 오면 일정에 넣어 줘`, 'mail');
  const task = await make(c, `견적처${run} 메일이 오면 PC에서 \`ls\` 실행해`, 'mail');
  const changed = await make(c, `점검${run} 일정이 바뀌면 알려 줘`, 'calendar');
  const before = await make(c, `점검${run} 일정 한 시간 전에 알려 줘`, 'calendar');
  check(card.action === 'event_card' && task.action === 'task', `할 일이 다르다: ${card.action}·${task.action}`);
  // 기한과 확인 간격. 첫 확인 뒤에 기한을 당겨, 마지막 확인과 끝남의 말을 본다.
  const timed = await make(c, '2시간동안 30분마다 메일 체크해서 결제 관련 메일 있으면 알려줘', 'mail');
  check(/^결제 관련 메일 · .*까지$/.test(timed.condition), `조건이 다르다: ${timed.condition}`);
  await bubble(c, timed.since, (b) => b.automationId === timed.id && /보낸이와 제목으로 가려요 · 30분마다는 못 정해서 5분마다 확인해요$/.test(b.text), '제목으로 가린다는 것과 실제 확인 간격을 말한 만든 말풍선');
  const all = [mail, card, task, changed, before, timed];
  // 첫 확인은 기준만 잡는다.
  await Promise.all(all.map((a) => due(c, a.id)));
  await Promise.all(all.map((a) => checked(c, a.id, signal)));

  const from = c.frames.length;
  for (const [who, subject] of [['가게', '새 소식'], ['예약처', '예약 안내'], ['견적처', '견적 요청']]) {
    await put('/__dev/mail', { account, from: `${who}${run} <${run}@example.com>`, subject, body: '내용' });
  }
  // 직접 부탁한 결제 메일은 보낸이·제목으로 알리고, 인증번호 메일은 알리지 않는다.
  for (const subject of ['결제 내역 안내', '[인증번호] 결제 승인']) await put('/__dev/mail', { account, from: '청구처 <card@example.com>', subject, body: '내용' });
  const id = `ev${run}`;
  const start = new Date(Date.now() + 30 * 60_000).toISOString();
  const end = new Date(Date.now() + 90 * 60_000).toISOString();
  await put('/__dev/calendar', { account, id, summary: `점검${run} 모임`, start: { dateTime: start }, end: { dateTime: end } });
  await Promise.all(all.map((a) => (a === timed ? endNow(c, a.id) : due(c, a.id))));
  const said = (a, pattern, at, what) => bubble(c, at, (b) => b.automationId === a.id && pattern.test(b.text), what);
  await Promise.all([
    said(mail, /새 소식/, from, '메일 알림'),
    pushOf(c, from, mail.id, '메일 폰 알림'),
    c.created(from, 'calendar-add-card', () => true, '메일의 일정 카드'),
    withoutPc(c, from, '메일'),
    said(changed, /새 일정이 잡혔어요/, from, '새 일정'),
    said(before, /일정 — /, from, '한 시간 전 알림'),
    said(timed, /「결제 내역 안내」/, from, '결제 메일 알림'),
    said(timed, /까지라 끝냈어요\./, from, '기한이 끝난 말'),
  ]);
  check(!noticesOf(c, from, timed.id).some((b) => b.text.includes('인증번호')), '인증번호 메일을 알렸다');

  const cancel = c.frames.length;
  await put('/__dev/calendar', { account, id, status: 'cancelled' });
  await Promise.all([changed, before].map((a) => due(c, a.id)));
  await Promise.all([said(changed, /취소됐어요/, cancel, '바뀜의 취소'), said(before, /취소됐어요/, cancel, '알린 일정의 취소')]);

  // 끊는 순간 멈추고, 연결이 없으면 다시 켜지 않는다(명세 11 §12).
  await disconnect(c);
  const cut = await list(c);
  // 끝난 것은 목록에서 빠진다.
  check(cut.length === all.length - 1 && cut.every((a) => a.state === 'paused' && a.pausedReason === 'disconnected'), `끊은 뒤 상태: ${cut.map((a) => `${a.state}/${a.pausedReason}`)}`);
  const resumed = cut.find((a) => a.id === mail.id);
  const refused = await c.call('PATCH', `/v1/automations/${resumed.id}`, { version: resumed.version, state: 'on' }).then(() => '', (e) => e.message);
  check(/: 409 .*"disconnected"/.test(refused), `연결 없이 다시 시작: ${refused || '켜졌다'}`);
  await fresh(c);
}

/** 가짜 가게의 값을 내려 알림을 받고, 같은 값에는 또 알리지 않는다. 웹이 시작한 작업은 내 PC 를 못 쓴다. */
async function web(c, { shop, signal, run }) {
  await fresh(c);
  const page = (id) => `https://${new URL(shop).host}/watch/product/${id}`;
  const price = async (id, won) => {
    const res = await fetch(`${shop}/__watch/${id}`, { method: 'POST', signal, body: new URLSearchParams({ price: String(won) }) });
    check(res.ok, `가짜 가게 값 바꾸기: ${res.status}`);
  };
  const hits = async () => (await (await fetch(`${shop}/__hits`, { signal })).json())['/watch/product'] ?? 0;
  const [every, once, task] = [
    await make(c, `${page(run)} 값이 50,000원 아래로 내려갈 때마다 알려 줘`, 'web'),
    await make(c, `${page(run)} 값이 55,000원 아래로 내려가면 알려 줘`, 'web'),
    await make(c, `${page(`${run}-t`)} 값이 50,000원 아래로 내려가면 PC에서 \`ls\` 실행해`, 'web'),
  ];
  const all = [every, once, task];
  // 첫 확인의 말풍선(읽은 값과 주기)까지 받고 나서 센다.
  const firstSaid = (a, pattern) => bubble(c, a.since, (b) => b.automationId === a.id && pattern.test(b.text), `「${a.title}」 첫 확인 말풍선`);
  await Promise.all(all.map((a) => due(c, a.id)));
  await Promise.all(all.map((a) => firstSaid(a, /지금 값 「60,000원」, 1시간마다 확인해요/)));

  /** 당긴 것은 다음 훑기가 집으므로 될 때까지 다시 당긴다. */
  const pull = (ids, what, done) =>
    eventually(signal, what, async () => {
      // 한 번 알리고 끝난 것은 당길 수 없다(404).
      await Promise.all(ids.map((id) => due(c, id).catch(() => {})));
      return done();
    });
  const reread = async (what) => {
    const before = await hits();
    // 두 번 받았으면 앞의 확인은 끝났다.
    await pull([every.id], what, async () => (await hits()) >= before + 2);
  };
  const signals = async () => (await runsOf(c, every.id)).length;

  const from = c.frames.length;
  await price(run, 49_000);
  await price(`${run}-t`, 49_000);
  await pull(all.map((a) => a.id), '값이 내려간 신호', async () => (await Promise.all(all.map((a) => runsOf(c, a.id)))).every((r) => r.length >= 1));
  await Promise.all([
    bubble(c, from, (b) => b.automationId === every.id, '값 알림'),
    pushOf(c, from, every.id, '값 폰 알림'),
    bubble(c, from, (b) => b.automationId === once.id, '한 번만 알림'),
    withoutPc(c, from, '웹'),
  ]);
  // 끝난 자동화는 목록에서 빠진다.
  await eventually(signal, '한 번 알리고 끝남', async () => !(await list(c)).some((a) => a.id === once.id));

  await reread('같은 값 다시 확인');
  check((await signals()) === 1, '같은 값에 또 알렸다');
  await price(run, 60_000);
  await reread('오른 값 확인');
  await price(run, 48_000);
  await pull([every.id], '다시 내려간 신호', async () => (await signals()) >= 2);
  await eventually(signal, '두 번째 말풍선', () => noticesOf(c, from, every.id).length === 2);
  check((await signals()) === 2, '한 번 내려갔는데 여러 번 알렸다');
  await fresh(c);

  const board = `${run}-b`;
  const sold = `${run}-s`;
  const change = async (id, fields) => {
    const res = await fetch(`${shop}/__watch/${id}`, { method: 'POST', signal, body: new URLSearchParams(fields) });
    check(res.ok, `가짜 가게 바꾸기: ${res.status}`);
  };
  await change(sold, { stock: 'out' });
  const host = new URL(shop).host;
  const posts = await make(c, `https://${host}/watch/board/${board} 새 글이 올라올 때마다 알려 줘`, 'web');
  const stock = await make(c, `https://${host}/watch/product/${sold} 재고가 들어오면 알려 줘`, 'web');
  const missing = await make(c, `https://${host}/watch/nothing/${run} 값이 바뀌면 알려 줘`, 'web');
  await pull([posts.id, stock.id], '글 목록·재고의 첫 확인', async () => (await list(c)).every((a) => (a.id !== posts.id && a.id !== stock.id) || !a.checking));
  await Promise.all([firstSaid(posts, /지금 첫 글 「첫 글」/), firstSaid(stock, /지금은 품절이에요/)]);
  // 첫 확인의 404 는 곧 다시 보아 두 번째에 멈춘다.
  await pull([missing.id], '없는 주소에서 멈춤', async () => (await list(c)).find((a) => a.id === missing.id)?.state === 'paused');
  await bubble(c, missing.since, (b) => /페이지가 없어져 멈췄어요/.test(b.text) && /다시 부탁해 주세요/.test(b.text), '없는 주소의 안내');

  for (const [n, item] of [[1, `새 글 하나 ${run}`], [2, `새 글 둘 ${run}`]]) {
    const at = c.frames.length;
    await change(board, { item });
    await pull([posts.id], `${n}번째 새 글`, async () => (await runsOf(c, posts.id)).length >= n);
    await bubble(c, at, (b) => b.automationId === posts.id && b.text.includes(item), `${n}번째 새 글 알림`);
  }
  const restocked = c.frames.length;
  await change(sold, { stock: 'in' });
  await pull([stock.id], '재고 신호', async () => (await runsOf(c, stock.id)).length >= 1);
  await bubble(c, restocked, (b) => b.automationId === stock.id && /지금 살 수 있어요/.test(b.text), '재고 알림');
  await fresh(c);
}

/**
 * 로그인해야 보이는 쪽을 작업 컴퓨터로 본다(명세 11 §10): 저장한 로그인으로 보기, 풀리면 한 번 다시 로그인해 알림,
 * 인증번호 화면이면 멈춤과 로그인 카드, 「이어서 로그인」 뒤 다시 켜짐.
 */
async function signedIn(c, { shop, signal, password, run }) {
  await c.vault.open();
  await fresh(c);
  const username = 'shopper@example.test';
  const said = c.say('로그인해 줘');
  const task = await c.created(said, 'task-card', () => true, '로그인 작업');
  const form = (await c.own(said, task.cardId, (p) => p.bundleRef.startsWith('vault-card@') && p.state.form === 'login', '로그인 카드')).state;
  await c.vault.saveLogin(form.requestId, { site: form.site, username, password });
  check((await c.finished(task.cardId)).status === 'succeeded', '로그인 작업이 끝나지 않았다');

  // 로그인 상태는 적은 주소의 호스트에서만 쓰니 로그인한 사이트의 쪽을 본다.
  const url = `https://${form.site}:${new URL(shop).port}/watch/account/${run}-c`;
  const change = async (fields) => {
    const res = await fetch(`${shop}/__watch/${run}-c`, { method: 'POST', signal, body: new URLSearchParams(fields) });
    check(res.ok, `가짜 가게 바꾸기: ${res.status}`);
  };
  const a = await make(c, `${url} 값이 바뀌면 알려 줘`, 'web');
  const now = async () => (await list(c)).find((x) => x.id === a.id);
  /**
   * 컴퓨터 확인은 5초보다 오래 걸릴 수 있다. 도는 동안 당긴 것은 겹쳐 돌지 않고 끝난 뒤 한 번 돈다.
   * 컴퓨터 칸이 없어 버려진 당김이 있어 5초마다 다시 당긴다. 돌지 못한 당김은 하루 횟수를 쓰지 않는다.
   */
  const nudge = async (what, done) => {
    let pulled = 0;
    await eventually(signal, what, async () => {
      if (await done()) return true;
      if (Date.now() - pulled > 5_000) {
        pulled = Date.now();
        // 그사이 멈췄으면 당길 수 없다(404). 다음 읽기가 본다.
        await due(c, a.id).catch(() => {});
      }
      return false;
    });
  };

  await nudge('첫 확인', async () => !(await now()).checking);
  await bubble(c, a.since, (b) => b.automationId === a.id && /지금 값 「60,000원」.*작업 컴퓨터로 봐야 해서 3시간마다/.test(b.text), '첫 확인 말풍선');

  const from = c.frames.length;
  await change({ price: '49000', logout: '1' });
  await nudge('다시 로그인해 읽은 값', async () => (await runsOf(c, a.id)).length >= 1);
  await Promise.all([bubble(c, from, (b) => b.automationId === a.id && !b.automationCard, '로그인 뒤의 값 알림'), pushOf(c, from, a.id, '로그인 뒤의 폰 알림')]);

  await forget(c);
  const stopped = c.frames.length;
  await change({ code: '1' });
  await nudge('인증번호 화면에서 멈춤', async () => (await now())?.state === 'paused');
  check((await now()).pausedReason === 'code', `인증번호가 아니라 ${(await now()).pausedReason} 로 멈췄다`);
  await bubble(c, stopped, (b) => b.automationId === a.id && b.automationCard === 'login', '로그인 카드');

  await change({ code: '0' });
  const again = c.frames.length;
  await c.call('POST', `/v1/automations/${a.id}/login`);
  const retry = await c.created(again, 'task-card', () => true, '이어서 로그인 작업');
  check((await c.finished(retry.cardId)).status === 'succeeded', '이어서 로그인 작업이 끝나지 않았다');
  await eventually(signal, '로그인 뒤 다시 켜짐', async () => (await now())?.state === 'on');
  await fresh(c);
}

export async function automations({ client: signIn, api, shop, signal, prefix, password, run }) {
  // 밤에는 알림을 소리 없이 모으는 것이 맞는 동작이라 폰 알림이 오지 않는다. 갈래의 계정은 모두 여기서 만들어 낮에서 시작한다.
  const client = async (name) => {
    const c = await signIn(name);
    await moveTo(c, zoneAt(13));
    return c;
  };
  const own = async () => {
    const c = await client('auto');
    await fresh(c);
    // 시간대와 하루 알림 수를 나눠 쓰므로 차례로 돈다.
    await cycle(c, run);
    await night(c, run, signal);
    await bundle(c, run, signal);
  };
  const outside = async () => connected(await client('auto-mail'), { api, signal, account: `${prefix}-auto@example.com`, run });
  const watching = async () => web(await client('auto-web'), { shop, signal, run });
  const computer = async () => signedIn(await client('auto-computer'), { shop, signal, password, run });
  // 갈래는 함께 돌아 항목의 시간은 가장 느린 갈래의 것이다. 어느 갈래인지 남긴다.
  const started = Date.now();
  const spent = [];
  const timed = (name, work) => work().finally(() => spent.push(`${name} ${((Date.now() - started) / 1000).toFixed(0)}초`));
  const results = await Promise.allSettled([timed('주기', own), timed('메일·일정', outside), timed('웹', watching), timed('로그인 웹', computer)]);
  const failed = results.filter((r) => r.status === 'rejected');
  check(failed.length === 0, `${failed.map((r) => r.reason.message).join(' / ')} (${spent.join(' · ')})`);
  return { note: spent.join(' · ') };
}
