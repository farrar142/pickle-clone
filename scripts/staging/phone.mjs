// 전화 확인. 서버의 전화선에 따라 한쪽을 돈다. 마이크 없이 돌고 가짜 모델 앞에서만 돈다.
// 연습 전화(#524): 채팅 → 허락 카드 → 승인 → 받기 → 대본 「바로 승낙」 → 결과 말풍선 → 전화 기록.
// 실제 전화의 코드 경로: 채팅 → 허락 카드 → 승인 → 가짜 상대(deploy/fake-carrier)와 통화 → 결과 말풍선 → 전화 기록.
import { broken, ear, join, loadRtc, seconds, within } from './call.mjs';

/** 대본의 말마다 답을 읽어 주는 동안을 기다린다. */
const TALK_MS = 60_000;

/** 오늘에서 `days` 일 뒤의 「M월 D일」. */
function dayAfter(days) {
  const at = new Date(Date.now() + days * 86_400_000);
  return `${at.getMonth() + 1}월 ${at.getDate()}일`;
}

/** 전화가 만들면 안 되는 것: 기억과 예약 작업. */
async function kept(c) {
  const [{ facts }, { schedules }] = await Promise.all([c.call('GET', '/v1/facts'), c.call('GET', '/v1/schedules')]);
  return JSON.stringify([facts.map((f) => f.id).sort(), schedules.map((s) => s.id).sort()]);
}

/** 예약을 받아 주는 가게(docs/staging.md 의 번호표). */
const FAKE_SHOP = '02-0000-0011';

/** 울림·첫 말·확정까지 소리로 오간다. */
const REAL_CALL_MS = 90_000;

/** 「내 전화번호」 경로는 실제 전화선에서만 있다. */
async function realPhoneOn(c) {
  return c.call('GET', '/v1/me/phone').then(
    () => true,
    (e) => {
      if (/: 404 /.test(e.message)) return false;
      throw e;
    },
  );
}

/** 걸기부터 결과까지. 진짜 업체로 나가지 않는 서버에서만 통하는 번호를 쓴다. */
async function realCall({ client: c, run }) {
  const label = `확인 식당 ${run}`;
  const from = c.say(`${label} ${FAKE_SHOP}에 ${dayAfter(7)} 저녁 7시 2명 예약 전화해 줘`);
  const card = await within('모델·PHONE_LINE·PHONE_FAKE_ALLOW', c.created(from, 'phone-call-card', (s) => JSON.stringify(s).includes(label), '허락 카드'), '허락 카드');

  let phoneCallId = null;
  let done = false;
  try {
    const approved = c.frames.length;
    const startedAt = Date.now();
    await within('api', c.call('POST', `/v1/actions/${card.state.actionId}/approve`, { version: card.state.version, cardVersion: 3, shareNumber: false, when: card.state.when === 'morning' ? 'nightNow' : 'now' }), '「걸기」');
    const queued = await within('api', c.next(approved, (f) => f.type === 'phone.changed' && f.payload.status === 'queued' && f.payload, '줄 서기'), '줄 서기');
    phoneCallId = queued.phoneCallId;
    const result = await within(
      'worker·voice·livekit-sip·fake-carrier·게이트웨이',
      c.next(approved, (f) => f.type === 'message.created' && f.payload.message.body.fromCall === phoneCallId && f.payload.message.body, '결과 말풍선'),
      '결과 말풍선',
      REAL_CALL_MS,
    );
    done = true;
    const took = Date.now() - startedAt;
    const { phoneCall, lines } = await c.call('GET', `/v1/phone-calls/${phoneCallId}`);
    if (phoneCall.status !== 'completed' || phoneCall.result?.agreed !== 'yes') {
      throw broken('결과', `${phoneCall.status} · ${JSON.stringify(phoneCall.result)} · 「${result.text}」`);
    }
    if (!result.text?.startsWith(label)) throw broken('결과', `말풍선이 다르다: 「${result.text}」`);
    if (!lines.some((l) => l.speaker === 'other') || !lines.some((l) => l.speaker === 'pickle')) throw broken('기록', '주고받은 말이 없다');
    return { note: `실제 전화 경로(가짜 상대) · 승인 → 결과 ${seconds(took)}` };
  } finally {
    if (phoneCallId && !done) await c.call('POST', `/v1/phone-calls/${phoneCallId}/end`).catch(() => {});
  }
}

/** 통화가 꺼진 서버면 `{ skip }`, 아니면 걸린 시간 한 줄. */
export async function phoneCheck({ client: c, signal, run }) {
  const availability = await c.call('GET', '/v1/calls/availability');
  if (!availability.enabled) return { skip: '서버의 통화가 꺼져 있다' };
  if (availability.blocked === 'voice_unavailable') throw broken('게이트웨이', 'api 가 음성 게이트웨이에 닿지 않는다');
  return (await realPhoneOn(c)) ? realCall({ client: c, run }) : practiceCall({ client: c, signal, run });
}

export async function practiceCall({ client: c, signal, run }) {
  const rtc = await loadRtc();
  const before = await kept(c);
  const label = `확인 치과 ${run}`;
  const from = c.say(`${label}에 ${dayAfter(7)} 저녁 7시 진료 예약 되는지 연습 전화해 줘`);
  const card = await within('모델·PHONE_LINE·하루 10건', c.created(from, 'phone-call-card', (s) => JSON.stringify(s).includes(label), '허락 카드'), '허락 카드');

  const room = new rtc.Room();
  const heard = ear();
  let phoneCallId = null;
  let done = false;

  /** 이 전화의 `phone.changed`. 그 전에 전화가 실패·취소되면 그 상태를 낸다. */
  async function changed(where, at, status, what) {
    const found = await within(
      where,
      c.next(at, (f) => f.type === 'phone.changed' && (!phoneCallId || f.payload.phoneCallId === phoneCallId) && [status, 'failed', 'cancelled'].includes(f.payload.status) && f.payload, what),
      what,
    );
    if (found.status !== status) throw broken(where, `전화가 ${found.status} 가 됐다(${what} 전)`);
    return found;
  }

  try {
    const approved = c.frames.length;
    await within('api', c.call('POST', `/v1/actions/${card.state.actionId}/approve`, { version: card.state.version }), '「연습 전화 걸기」');
    phoneCallId = (await changed('api', approved, 'queued', '줄 서기')).phoneCallId;
    const ringAt = Date.now();
    await changed('게이트웨이·LiveKit·통화 자리(하루 10건)', approved, 'calling', '전화 울림');
    const rang = Date.now() - ringAt;

    const { url, token } = await within('api', c.call('POST', `/v1/phone-calls/${phoneCallId}/pick-up`), '받기');
    await join({ rtc, room, heard, url, token, signal });
    const joinedAt = Date.now();
    await within('음성 에이전트(voice)·합성', heard.enough(), '첫 인사 소리');
    const greeted = Date.now() - joinedAt;

    const scripted = c.frames.length;
    await within('api', c.call('POST', `/v1/phone-calls/${phoneCallId}/script`, { script: 'accept' }), '대본 「바로 승낙」');
    const result = await within(
      '음성 에이전트(voice)·모델·worker',
      c.next(scripted, (f) => f.type === 'message.created' && f.payload.message.body.fromCall === phoneCallId && f.payload.message.body, '결과 말풍선'),
      '결과 말풍선',
      TALK_MS,
    );
    done = true;
    if (!result.text?.startsWith(`연습 전화 · ${label}`) || !result.text.includes('상대가 조건대로 답했어요')) throw broken('결과', `말풍선이 다르다: 「${result.text}」`);

    const { phoneCall, lines } = await c.call('GET', `/v1/phone-calls/${phoneCallId}`);
    if (phoneCall.status !== 'completed' || phoneCall.result?.agreed !== 'yes') throw broken('기록', `${phoneCall.status} · ${JSON.stringify(phoneCall.result)}`);
    if (!lines.some((l) => l.speaker === 'other') || !lines.some((l) => l.speaker === 'pickle')) throw broken('기록', '주고받은 말이 없다');
    const { phoneCalls } = await c.call('GET', '/v1/phone-calls');
    if (!phoneCalls.some((p) => p.id === phoneCallId)) throw broken('기록', '전화 목록에 없다');
    if ((await kept(c)) !== before) throw broken('결과', '연습 전화가 기억이나 예약 작업을 만들었다');
    return { note: `승인 → 울림 ${seconds(rang)} · 받기 → 인사 ${seconds(greeted)}` };
  } finally {
    if (phoneCallId && !done) await c.call('POST', `/v1/phone-calls/${phoneCallId}/end`).catch(() => {});
    await room.disconnect().catch(() => {});
  }
}
