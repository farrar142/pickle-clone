// 먼저 말하기의 약속 메일(명세 22): 가짜 Google 의 새 메일 → 확인 당기기 → 말풍선·일정 카드·알림, 밤에 온 것은 낮에 모음 알림 하나, 끄기와 다시 켜기, 마감 메일의 알림.
// check.mjs 와 start_briefing.mjs 가 함께 쓴다. 서버에 DEV_CLOCK_ALLOW 와 PUSH_OVER_SOCKET 이 켜져 있어야 한다.
import { consent, disconnect } from './connect.mjs';

const check = (ok, why) => {
  if (!ok) throw new Error(why);
};

/** 지금이 [hour] 시쯤인 시간대. `Etc/GMT` 는 부호가 거꾸로다. */
export function zoneAt(hour, now = new Date()) {
  const offset = ((hour - now.getUTCHours() + 36) % 24) - 12;
  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
}

/** 내 연결의 확인을 지금 하게 한다. 첫 확인이 끝났으면 true. */
export const pullCheck = async (c) => (await c.call('POST', '/__dev/proactive/check')).ready;

/** 끝을 알리는 사건이 없는 것을 될 때까지 묻는다. */
async function until(done, signal) {
  while (!(await done())) await new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const timer = setTimeout(resolve, 500);
    signal.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), { once: true });
  });
}

/** 첫 확인이 끝날 때까지. 그 뒤에 온 메일부터 본다. */
export const watching = (c, signal) => until(() => pullCheck(c), signal);

/** 가짜 Google 의 `account` 메일함에 새 메일을 넣는다. [mail] 은 `{ from, subject, body, labels? }`. */
export async function sendMail(origin, signal, account, mail) {
  const res = await fetch(`${origin}/__dev/mail`, { method: 'POST', signal, body: JSON.stringify({ account, ...mail }) });
  check(res.ok, `가짜 Google /__dev/mail: ${res.status}`);
}

const APPOINTMENT = (who) => ({ from: `${who} <friend@example.com>`, subject: '점심 약속', body: '내일 오후 3시에 점심 약속 어때요?' });

/** [origin] 은 `connect.mjs` 의 `google` 이 낸 가짜 Google 의 주소. 연결과 비밀 보관이 켜진 채로 부른다. */
export async function proactiveMail(c, { origin, signal, account }) {
  const zone = (hour) => c.call('GET', '/v1/me', undefined, { 'x-time-zone': zoneAt(hour) });
  const bubble = (from, what) => c.next(from, (f) => f.type === 'message.created' && f.payload.message.role === 'pickle' && f.payload.message.body.record === '[기록] 제안함' && f.payload.message.body, what);
  const push = (from, what) => c.next(from, (f) => f.type === 'push' && f.payload.data.type === 'suggestion' && f.payload.data, what);

  await zone(12);
  await watching(c, signal);
  let from = c.frames.length;
  await sendMail(origin, signal, account, APPOINTMENT('김하늘'));
  await pullCheck(c);
  const said = await bubble(from, '약속 메일의 제안 말풍선');
  check(said.external === true, '제안 말풍선에 바깥 글 표시가 없다');
  await c.next(from, (f) => f.type === 'card.created' && f.payload.bundleRef.startsWith('calendar-add-card@') && (f.payload.state.rows ?? []).some((r) => r.value.includes('15:00')), '15시 일정 카드');
  await push(from, '제안 알림');

  await zone(23);
  from = c.frames.length;
  await sendMail(origin, signal, account, { ...APPOINTMENT('이서준'), subject: '상담 약속', body: '모레 오전 10시 상담 약속입니다.' });
  await pullCheck(c);
  await bubble(from, '밤에 온 약속의 말풍선');
  // 알림 관문은 말풍선 뒤에 돈다. 모인 것을 본 뒤에 낮으로 바꾼다.
  await until(async () => (await c.call('POST', '/__dev/proactive/check')).held > 0, signal);
  check(!c.frames.slice(from).some((f) => f.type === 'push' && f.payload.data.type === 'suggestion'), '밤인데 알림이 갔다');
  await zone(12);
  const held = await push(from, '밤에 모은 알림');
  check(held.title.startsWith('밤사이'), `모음 알림의 제목: ${held.title}`);

  // 끄면 열린 제안 카드를 거두고, 끈 사이의 메일은 다시 켠 뒤에도 제안하지 않는다.
  from = c.frames.length;
  c.say('이제 그만 제안해');
  await c.next(from, (f) => f.type === 'card.patch' && f.payload.ops.some((o) => o.path === '/status' && o.value === 'dismissed'), '열린 제안 카드 거두기');
  // 끄기의 답이 온 뒤에 다시 켠다. 답의 문구는 모델마다 다르다.
  const reply = (at, what) => c.next(at, (f) => f.type === 'message.created' && f.payload.message.role === 'pickle' && !f.payload.message.body.record, what);
  await reply(from, '끄기의 답');
  await sendMail(origin, signal, account, { from: '박지민 <friend@example.com>', subject: '티타임 약속', body: '내일 오전 11시에 티타임 약속 어때요?' });
  await pullCheck(c);
  let asked = c.frames.length;
  c.say('다시 제안해');
  await reply(asked, '다시 켜기의 답');
  await sendMail(origin, signal, account, { from: '정다은 <friend@example.com>', subject: '저녁 약속', body: '내일 오후 5시에 저녁 약속 어때요?' });
  await pullCheck(c);
  const card = await c.next(from, (f) => f.type === 'card.created' && f.payload.bundleRef.startsWith('calendar-add-card@') && f.payload.state, '다시 켠 뒤의 일정 카드');
  check(card.rows.some((r) => r.value.includes('17:00')), `끈 사이의 메일이 제안됐다: ${JSON.stringify(card.rows)}`);

  // 마감 메일 → 알림 예약의 말풍선, 예약을 당기면 울린다.
  const deadline = (at, what) => c.next(at, (f) => f.type === 'message.created' && f.payload.message.body.record === '[기록] 마감을 알림' && f.payload.message.body, what);
  const due = new Date(Date.now() + 10 * 86_400_000);
  from = c.frames.length;
  await sendMail(origin, signal, account, { from: '관리실 <office@example.com>', subject: '관리비 안내', body: `관리비 납부 마감은 ${due.getUTCMonth() + 1}월 ${due.getUTCDate()}일입니다.` });
  await pullCheck(c);
  const made = await deadline(from, '마감 알림을 만들었다는 말');
  from = c.frames.length;
  await c.call('POST', `/__dev/schedules/${made.scheduleId}/due`);
  const rung = await deadline(from, '마감 알림');
  check(rung.text.includes('관리비 안내'), `마감 알림의 글: ${rung.text}`);
}

/**
 * 새 브리핑의 시각은 08:54 이고, 위치를 알린 사람의 당긴 브리핑에는 날씨 줄과 답하지 않은 제안이 실린다(명세 22 §8).
 * [origin] 의 연결이 켜지고 브리핑 예약이 있는 채로 부른다.
 */
export async function briefingToday(c, { origin, signal, account }) {
  const briefing = (await c.call('GET', '/v1/schedules')).schedules.find((s) => s.kind === 'briefing');
  check(briefing?.rule.time === '08:54', `새 브리핑의 시각: ${briefing?.rule.time}`);
  await c.call('GET', '/v1/me', undefined, { 'x-time-zone': zoneAt(12) });
  await watching(c, signal);
  await c.call('POST', '/__dev/proactive/forget');
  let from = c.frames.length;
  await sendMail(origin, signal, account, { ...APPOINTMENT('최서윤'), subject: '산책 약속', body: '내일 오후 1시에 산책 약속 어때요?' });
  await pullCheck(c);
  // 연결 직후의 제안이 앞선 메일의 일정 카드를 늦게 올릴 수 있어 제목으로 가린다.
  await c.next(from, (f) => f.type === 'card.created' && f.payload.bundleRef.startsWith('calendar-add-card@') && (f.payload.state.rows ?? []).some((r) => r.value.includes('산책')), '산책 일정 카드');

  const { deviceId } = await c.call('GET', '/v1/phone-data');
  const kinds = ['location', 'location_background'].map((kind) => `/v1/devices/${deviceId}/phone-data/${kind}`);
  for (const path of kinds) await c.call('PUT', path);
  await c.call('POST', '/v1/location', { lat: 37.5665, lng: 126.978, event: 'move' });
  from = c.frames.length;
  await c.call('POST', `/__dev/schedules/${briefing.id}/due`);
  const { state } = await c.next(from, (f) => f.type === 'card.created' && f.payload.bundleRef.startsWith('briefing-card@') && f.payload, '날씨와 제안의 브리핑');
  const lines = (title) => state.sections.find((s) => s.title === title)?.lines ?? [];
  check(/최저 -?\d+°C 최고 -?\d+°C/.test(lines('날씨')[0] ?? ''), `날씨 구획: ${JSON.stringify(state.sections)}`);
  check(lines('제안').some((l) => l.includes('산책')), `제안 구획: ${JSON.stringify(state.sections)}`);
  // 비운 뒤에 온 메일은 산책 하나다. 다른 것이 있으면 연결 직후의 훑기가 늦게 돌아 하루 상한을 쓴 것이다.
  check(lines('제안').length === 1, `기다린 뒤에 앞선 메일의 제안이 왔다: ${JSON.stringify(lines('제안'))}`);
  for (const path of kinds) await c.call('DELETE', path);
  await c.call('POST', '/__dev/proactive/forget');
}

/**
 * 답장 제안의 「초안 써 줘」는 보내기 카드가 되고, 맡길 일의 「맡길게」는 고정 문장의 내 메시지와 허락 카드가 된다.
 * `autonomy` 가 「필요할 때만」이어도 카드가 뜬다. [origin] 의 연결이 켜지고 첫 확인이 끝난 뒤에 부른다.
 */
export async function proactiveAnswers(c, { origin, signal, account }) {
  await c.call('GET', '/v1/me', undefined, { 'x-time-zone': zoneAt(12) });
  await c.call('PUT', '/v1/pickle/autonomy', { autonomy: 'ask_irreversible' });
  // 앞에서 쓴 하루 상한을 비운다.
  await c.call('POST', '/__dev/proactive/forget');
  const offered = async (mail, label) => {
    const from = c.frames.length;
    await sendMail(origin, signal, account, mail);
    await pullCheck(c);
    return (await c.next(from, (f) => f.type === 'card.created' && f.payload.bundleRef.startsWith('suggestion-card@') && f.payload.state.approveLabel === label && f.payload, `「${label}」 제안`)).state;
  };
  const press = (card) => c.call('POST', `/v1/actions/${card.actionId}/approve`, { version: card.version });
  const asks = (from, what) => c.next(from, (f) => f.type === 'card.created' && /^(mail-send|permission)-card@/.test(f.payload.bundleRef) && f.payload, what);

  const reply = await offered({ from: '정유진 <yujin@example.com>', subject: '자료 확인', body: '보내 드린 자료 보시고 의견을 답장 주세요.' }, '초안 써 줘');
  let from = c.frames.length;
  await press(reply);
  await asks(from, '답장 초안의 보내기 카드');

  const errand = await offered({ from: '항공사 <air@example.com>', subject: '항공편 결항 안내', body: '예약하신 항공편이 결항되었습니다. 이 메일에 답장하시면 환불해 드립니다.' }, '맡길게');
  from = c.frames.length;
  await press(errand);
  await c.next(from, (f) => f.type === 'message.created' && f.payload.message.role === 'user' && f.payload.message.body.fromSuggestion === true && f.payload.message.body.text === '환불 알아보기 맡길게', '「맡길게」의 내 메시지');
  await asks(from, '맡은 일의 허락 카드');
}

/**
 * 겹치는 새 일정 → 제안, 「옮겨 줘」 → 어느 것을 언제로 옮길지 묻고, 답하면 일정 바꾸기 카드가 뜬다.
 * [origin] 의 연결(캘린더 포함)이 켜지고 첫 확인이 끝난 뒤에 부른다.
 */
export async function proactiveClash(c, { origin, signal, account }) {
  await c.call('GET', '/v1/me', undefined, { 'x-time-zone': 'Asia/Seoul' });
  await c.call('POST', '/__dev/proactive/forget');
  const day = new Date(Date.now() + 33 * 3_600_000).toISOString().slice(0, 10);
  const id = Date.now().toString(36);
  const put = async (key, summary, from, to) => {
    const at = (time) => ({ dateTime: `${day}T${time}:00+09:00` });
    const res = await fetch(`${origin}/__dev/calendar`, { method: 'POST', signal, body: JSON.stringify({ account, id: `${key}-${id}`, summary, start: at(from), end: at(to) }) });
    check(res.ok, `가짜 Google /__dev/calendar: ${res.status}`);
  };
  await put('dentist', '치과', '15:00', '16:00');
  const from = c.frames.length;
  const offer = () => c.frames.slice(from).find((f) => f.type === 'card.created' && f.payload.bundleRef.startsWith('suggestion-card@') && f.payload.state.approveLabel === '옮겨 줘');
  // 당길 때마다 메일 확인도 지금이 되어 임대를 먼저 잡는다. 한 번 당기고 훑기 두 번(30초씩)을 넘게 기다린 뒤에 다시 한다.
  // 첫 확인이 지금 위치만 잡았을 수 있어 다시 할 때는 일정을 고쳐 둔다.
  let pulled = 0;
  await until(async () => {
    if (!offer() && Date.now() - pulled > 70_000) {
      await put('meet', '거래처 미팅', '15:30', '16:30');
      await pullCheck(c);
      pulled = Date.now();
    }
    return !!offer();
  }, signal);
  const card = offer().payload.state;
  let at = c.frames.length;
  await c.call('POST', `/v1/actions/${card.actionId}/approve`, { version: card.version });
  await c.next(at, (f) => f.type === 'message.created' && f.payload.message.role === 'pickle' && f.payload.message.body.text?.includes('언제로 옮길까요') && f.payload, '옮길 때를 묻는 말풍선');
  at = c.frames.length;
  c.say('거래처 미팅 일정 내일 오후 5시로 옮겨 줘');
  await c.next(at, (f) => f.type === 'card.created' && /^calendar-/.test(f.payload.bundleRef) && (f.payload.state.rows ?? []).some((r) => r.value.includes('17:00')) && f.payload, '일정 바꾸기 카드');
}

/** 「알려 줘」 없는 말에 알림이 잡히고, 당기면 말풍선이 온다(명세 22 §6). */
export async function proactiveFollowUp(c) {
  await c.call('GET', '/v1/me', undefined, { 'x-time-zone': 'Asia/Seoul' });
  await c.call('POST', '/__dev/proactive/forget');
  let from = c.say('내일 저녁은 파스타 해 먹을래');
  const made = await c.next(from, (f) => f.type === 'message.created' && f.payload.message.body.text?.startsWith('예약했어요: ') && f.payload.message.body.scheduleId, '다시 꺼내기 예약');
  from = c.frames.length;
  await c.call('POST', `/__dev/schedules/${made}/due`);
  await c.next(from, (f) => f.type === 'message.created' && f.payload.message.role === 'pickle' && f.payload.message.body.text?.includes('파스타') && !f.payload.message.body.text.startsWith('예약') && f.payload, '다시 꺼낸 말');
}

/**
 * 피클로 보낸 메일은 답장 확인이 잡히고, 첫 확인에 답장이 없으면 한 번만 알린다(명세 22 §6).
 * [origin] 의 연결이 켜진 채로 부른다.
 */
export async function proactiveNoReply(c, { signal }) {
  await c.call('GET', '/v1/me', undefined, { 'x-time-zone': 'Asia/Seoul' });
  await c.call('POST', '/__dev/proactive/forget');
  let from = c.say('a@example.com 에게 견적 문의 메일 보내 줘');
  const card = await c.next(from, (f) => f.type === 'card.created' && f.payload.bundleRef.startsWith('mail-send-card@') && f.payload.state, '보내기 카드');
  from = c.frames.length;
  await c.call('POST', `/v1/actions/${card.actionId}/approve`, { version: card.version });
  const id = await c.next(from, (f) => f.type === 'message.created' && f.payload.message.body.text?.includes('부터 확인할게요') && f.payload.message.body.scheduleId, '답장 확인 예약');
  const ran = async (times) => {
    await c.call('POST', `/__dev/schedules/${id}/due`);
    await until(async () => (await c.call('GET', `/v1/schedules/${id}/runs`)).runs.filter((r) => r.status === 'succeeded').length >= times, signal);
  };
  const silent = (f) => f.type === 'message.created' && f.payload.message.body.text?.startsWith('아직 답장이 없어요');
  from = c.frames.length;
  await ran(1);
  await c.next(from, (f) => silent(f) && f.payload, '아직 답장이 없다는 말');
  from = c.frames.length;
  await ran(2);
  check(!c.frames.slice(from).some(silent), '답장이 없다는 말을 두 번 했다');
  await c.call('DELETE', `/v1/schedules/${id}`);
}

/**
 * 연결만으로 오늘 일정 말·마감 알림·제안이 온다(명세 22 §4 「연결 직후」). 앞선 확인의 메일·일정과 섞이지 않게 새 계정을 쓴다.
 * 비밀 보관이 켜진 채로 부른다. 끝나면 연결과 만든 알림을 치운다.
 */
export async function proactiveConnected(c, { api, signal }) {
  const clear = async () => {
    await disconnect(c);
    const { schedules } = await c.call('GET', '/v1/schedules');
    for (const s of schedules.filter((s) => s.kind !== 'briefing')) await c.call('DELETE', `/v1/schedules/${s.id}`);
    await c.call('POST', '/__dev/proactive/forget');
  };
  await c.call('GET', '/v1/me', undefined, { 'x-time-zone': 'Asia/Seoul' });
  await clear();
  const id = Date.now().toString(36);
  const account = `greet-${id}@example.com`;
  const { origin, allow } = await consent(c, { api, signal, account });
  const day = (after) => new Date(Date.now() + 9 * 3_600_000 + after * 86_400_000).toISOString().slice(0, 10);
  const put = async (key, summary, after) => {
    const body = { account, id: `${key}-${id}`, summary, start: { date: day(after) }, end: { date: day(after + 1) } };
    const res = await fetch(`${origin}/__dev/calendar`, { method: 'POST', signal, body: JSON.stringify(body) });
    check(res.ok, `가짜 Google /__dev/calendar: ${res.status}`);
  };
  await put('today', '워크숍', 0);
  await put('renew', '보험 갱신', 10);
  const due = day(20);
  await sendMail(origin, signal, account, { from: '관리실 <office@example.com>', subject: '수도 요금 납부 안내', body: `${Number(due.slice(5, 7))}월 ${Number(due.slice(8))}일까지 납부해 주세요.` });
  await sendMail(origin, signal, account, APPOINTMENT('한지우'));

  const from = c.frames.length;
  const reason = await allow();
  check(!reason, `구글 연결 실패: ${reason}`);
  const bubble = (record, text, what) => c.next(from, (f) => f.type === 'message.created' && f.payload.message.body.record === record && f.payload.message.body.text.includes(text) && f.payload.message.body, what);
  const today = await bubble('[기록] 오늘 일정을 알림', '워크숍', '오늘 남은 일정 말');
  check(today.external === true, '일정 말에 바깥 글 표시가 없다');
  await bubble('[기록] 마감을 알림', '보험 갱신', '일정의 마감 알림');
  await bubble('[기록] 마감을 알림', '수도 요금', '메일의 마감 알림');
  await bubble('[기록] 제안함', '약속', '연결 직후의 제안');
  await clear();
}

/**
 * 먼저 말하기의 확인 전부. check.mjs 와 start_briefing.mjs 가 같은 순서로 돈다.
 * [origin] 의 연결이 켜지고, 브리핑은 `connect.mjs` 의 `freshBriefing` 으로 생긴 것을 본 뒤에 부른다.
 * worker 는 브리핑을 다음 정리에서 만들어, 연결만 하고 바로 읽으면 없을 수 있다.
 */
export async function speakFirst(c, o) {
  await briefingToday(c, o);
  // 브리핑이 뒤의 확인 사이에 끼지 않게 지운다.
  const { schedules } = await c.call('GET', '/v1/schedules');
  await c.call('DELETE', `/v1/schedules/${schedules.find((s) => s.kind === 'briefing').id}`);
  await proactiveMail(c, o);
  await proactiveAnswers(c, o);
  await proactiveClash(c, o);
  await proactiveFollowUp(c);
  await proactiveNoReply(c, o);
  await proactiveConnected(c, o);
}
