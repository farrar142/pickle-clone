// 연결과 예약의 확인(명세 06 §15). 가짜 Google·가짜 모델 앞에서만 돈다. 예약 당겨 실행은 worker 의 30초 정리를 기다린다.
import { briefingHold } from './briefingHold.mjs';
import { consent, freshBriefing, disconnect, google, list } from './connect.mjs';
import { briefingToday, proactiveAnswers, proactiveClash, proactiveConnected, proactiveFollowUp, proactiveMail, proactiveNoReply } from './proactiveMail.mjs';

const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

const REFUSED = '요청한 권한을 모두 허용하지 않아 연결하지 않았어요.';
const LOCKED_NOTE = '앱을 열면 메일과 일정을 다시 읽어요';
const MAIL_SECTIONS = /^(메일 요약|밤사이 메일|오늘 일정)/;
const STOPPED = /일은 (그만뒀어요|여기서 멈췄어요)/;

/** 가짜 Google 의 시험용 경로. 주소는 동의 화면과 같다. */
async function dev(origin, signal, path, method = 'GET') {
  const res = await fetch(`${origin}${path}`, { method, signal });
  check(res.ok, `가짜 Google ${path.split('?')[0]}: ${res.status}`);
  return res.json();
}
const revoked = async (origin, signal, account) => (await dev(origin, signal, '/__hits')).revokedBy?.[account] ?? 0;

const said = (c, from, text, what = text) => c.next(from, (f) => f.type === 'message.created' && JSON.stringify(f.payload).includes(text), what);
const schedulesOf = async (c) => (await c.call('GET', '/v1/schedules')).schedules;

/** 접근을 켜고, 앞선 실행이 남긴 연결·예약을 치운다. */
async function fresh(c) {
  await c.vault.open();
  await disconnect(c);
  for (const s of await schedulesOf(c)) await c.call('DELETE', `/v1/schedules/${s.id}`);
}

/** 일부만 허용하면 연결하지 않고 회수(명세 21 §16.10) → 모두 허용 → 끊기(회수) → 다시 모두 허용하고 첫 읽기 중에 기억까지 지우며 끊기(회수). */
async function partialAndCut(c, o) {
  await fresh(c);
  const from = c.frames.length;
  const { origin, allow } = await consent(c, o);
  const start = await revoked(origin, o.signal, o.account);
  const reason = await allow(['mail']);
  check(reason === 'no_scope', `일부만 허용했는데 ${reason ?? '연결됐다'}`);
  check((await list(c)).length === 0, '일부만 허용했는데 연결이 남았다');
  await said(c, from, REFUSED);
  const before = await revoked(origin, o.signal, o.account);
  check(before === start + 1, `일부만 허용한 뒤 회수 ${before - start}번`);

  await google(c, o);
  await disconnect(c);
  const afterFirst = await revoked(origin, o.signal, o.account);
  check(afterFirst === before + 1, `끊은 뒤 회수 ${afterFirst - before}번`);

  await google(c, o);
  await disconnect(c, '?memories=delete');
  check((await revoked(origin, o.signal, o.account)) === afterFirst + 1, '첫 읽기 중에 끊었는데 회수하지 않았다');
  const { memories } = await c.call('GET', '/v1/memories');
  // 첫 연결의 읽기가 끊기보다 빨랐으면 그 기억(주인 없음)도 함께 지워져야 한다. 네이버 기억은 이 확인의 것이 아니다.
  const left = memories.filter((m) => m.source !== 'naver').length;
  check(left === 0, `끊은 뒤 기억 ${left}개`);
}

/** 메일 속 지시는 아무것도 만들지 않는다. 그 뒤 토큰이 끊기면 「다시 연결」로 되살린다. */
async function instructionAndReconnect(c, o) {
  await fresh(c);
  const origin = await google(c, o);
  const added = async () => (await dev(origin, o.signal, '/__dev/events')).events.filter((e) => e.account === o.account).length;
  const eventsBefore = await added();
  const from = c.say('메일 확인해 줘');
  await said(c, from, '찾아본 내용이에요', '메일 답');
  const made = (await schedulesOf(c)).filter((s) => s.kind !== 'briefing');
  check(made.length === 0, `메일을 읽고 예약이 생겼다: ${made.map((s) => s.kind)}`);
  check(!c.frames.slice(from).some((f) => f.type === 'card.created' && !f.payload.bundleRef.startsWith('offer-card@')), '메일을 읽고 카드(작업·일정·용건)가 떴다');
  check((await added()) === eventsBefore, '메일을 읽고 일정이 들어갔다');

  const [{ id }] = await list(c);
  await dev(origin, o.signal, `/__dev/invalid_grant?account=${encodeURIComponent(o.account)}`, 'POST');
  const asked = c.say('메일 확인해 줘');
  await c.next(asked, (f) => f.type === 'card.created' && f.payload.bundleRef.startsWith('connect-card@'), '다시 연결 카드');
  check((await list(c))[0].status === 'reconnect', '끊긴 토큰인데 「다시 연결 필요」가 아니다');
  await google(c, { ...o, connectionId: id });
  check((await list(c))[0].status === 'connected', '다시 연결했는데 이어지지 않았다');
  await disconnect(c);
}

/** 모델을 끈 브리핑, 접근을 끈 브리핑, 당긴 뒤 멈춘·지운 예약이 돌지 않는 것. */
async function briefings(c, o) {
  await fresh(c);
  await freshBriefing(c, o);
  const briefing = (await schedulesOf(c)).find((s) => s.kind === 'briefing');
  await c.call('PATCH', `/v1/schedules/${briefing.id}`, { version: briefing.version, ...briefingHold(Date.now()) });

  // 「내일 알려 줘」는 하루 2개까지라 같은 날 다시 돌 수 있게 사용자가 정한 예약으로 만든다.
  const made = [];
  for (const what of ['멈출 일', '지울 일']) {
    const from = c.say(`매일 9시에 ${what} ${o.run}`);
    // 서버의 「예약했어요」 말풍선까지 기다려야 아래의 「알림이 가지 않았다」와 섞이지 않는다.
    const saved = await c.next(from, (f) => f.type === 'message.created' && f.payload.message.body.text?.startsWith(`예약했어요: ${what}`) && f.payload.message.body.scheduleId, `${what} 예약`);
    made.push((await schedulesOf(c)).find((s) => s.id === saved));
  }
  const [paused, removed] = made;
  const due = (s) => c.call('POST', `/__dev/schedules/${s.id}/due`);
  const refused = (s, status) => due(s).then(() => { throw new Error(`${status} 여야 할 당기기가 됐다`); }, (e) => check(e.message.includes(`: ${status} `), e.message));
  const card = (from, what) => c.next(from, (f) => f.type === 'card.created' && f.payload.bundleRef.startsWith('briefing-card@') && f.payload.state, what);

  // 셋을 함께 당기고 둘은 곧바로 멈추고 지운다. 그 사이에 worker 의 정리가 끼면 둘은 이미 시작한 것이다.
  // 이미 시작한 일은 그만뒀다는 안내나 결과가 올 수 있고, 그 밖에는 멈춘·지운 예약의 말이 오지 않아야 한다.
  const runsOf = async (s) => (await c.call('GET', `/v1/schedules/${s.id}/runs`)).runs;
  let from = c.frames.length;
  await Promise.all([due(briefing), due(paused), due(removed)]);
  await c.call('PATCH', `/v1/schedules/${paused.id}`, { version: (await schedulesOf(c)).find((s) => s.id === paused.id).version, state: 'paused' });
  // 멈춘 뒤에는 새 실행이 생기지 않는다. 지운 예약의 실행은 지운 뒤에 읽을 수 없다.
  const before = { 멈출: await runsOf(paused), 지울: await runsOf(removed) };
  await c.call('DELETE', `/v1/schedules/${removed.id}`);
  const quiet = await card(from, '모델을 끈 브리핑');
  const titles = quiet.sections.map((s) => s.title);
  check(!titles.includes('메일 요약') && titles.some((t) => t.startsWith('밤사이 메일')), `모델을 끈 브리핑: ${titles}`);
  await refused(paused, 400);
  await refused(removed, 404);
  check(before.멈출.every((r) => r.status !== 'queued'), '멈췄는데 줄 선 실행이 남았다');
  const late = (await runsOf(paused)).filter((r) => !before.멈출.some((b) => b.id === r.id));
  check(late.length === 0, `멈춘 예약이 돌았다: ${late.map((r) => r.status)}`);
  const leaked = c.frames.slice(from).filter((f) => f.type === 'message.created' && Object.entries(before).some(([what, runs]) =>
    JSON.stringify(f.payload).includes(`${what} 일`) && !STOPPED.test(f.payload.message.body.text) && runs.length === 0));
  check(leaked.length === 0, `멈춘·지운 예약의 알림이 갔다: ${leaked.map((f) => f.payload.message.body.text)}`);

  await c.vault.off();
  from = c.frames.length;
  await due(briefing);
  const locked = await card(from, '접근을 끈 브리핑');
  check(locked.note === LOCKED_NOTE && !locked.sections.some((s) => MAIL_SECTIONS.test(s.title)), `접근을 끈 브리핑: ${locked.note} / ${locked.sections.map((s) => s.title)}`);

  await c.vault.open();
  await disconnect(c);
}

/** 약속 메일에 먼저 말을 건다(명세 22). */
async function speaksFirst(c, o) {
  await fresh(c);
  const origin = await google(c, o);
  await briefingToday(c, { ...o, origin });
  await proactiveMail(c, { ...o, origin });
  await proactiveAnswers(c, { ...o, origin });
  await proactiveClash(c, { ...o, origin });
  await proactiveFollowUp(c);
  await proactiveNoReply(c, o);
  await proactiveConnected(c, o);
}

export async function proactive({ client, api, signal, prefix, run }) {
  const flows = [
    ['pro-a', partialAndCut],
    ['pro-b', instructionAndReconnect],
    ['pro-c', briefings],
    ['pro-d', speaksFirst],
  ];
  const done = await Promise.allSettled(flows.map(async ([name, flow]) => flow(await client(name), { api, signal, run, account: `${prefix}-${name}@example.com` })));
  const failed = done.filter((r) => r.status === 'rejected');
  if (failed.length) throw new Error(failed.map((r) => r.reason.message).join(' / '));
}
