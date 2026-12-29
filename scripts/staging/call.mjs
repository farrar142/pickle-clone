// 통화 확인(#524 일부): 실제 LiveKit·음성 게이트웨이를 거쳐 한 통화를 한다. 마이크 없는 `say` 를 먼저,
// 소리 파일(`call.wav`, 합성음)을 다음에 보내 어디서 끊겼는지 가른다. 가짜 모델 앞에서만 돈다.
import { readFile } from 'node:fs/promises';

/** 네이티브 모듈은 voice 앱의 것을 쓴다(glibc 에서만 돈다). */
const RTC = '../../server/apps/voice/node_modules/@livekit/rtc-node/dist';
const RATE = 16_000;
const FRAME = RATE / 100;
/** 말 끝을 알아채게 뒤에 붙여 보내는 무음. */
const TAIL_FRAMES = 150;
/** 단계 하나의 상한. */
const STEP_MS = 20_000;
/** 이보다 큰 표본이 있는 조각만 소리로 센다. */
const LOUD = 500;
/** 「음,」 한 마디보다 길게 들려야 답 소리다. */
const HEARD_SAMPLES = RATE / 2;

export const broken = (where, message) => Object.assign(new Error(`끊긴 곳: ${where} — ${message}`), { where });
export const seconds = (ms) => `${(ms / 1000).toFixed(1)}초`;

/** `work` 를 `ms` 안에서. 넘거나 실패하면 어디서 끊겼는지 붙인다. */
export function within(where, work, what, ms = STEP_MS) {
  let timer;
  const late = new Promise((_, reject) => (timer = setTimeout(() => reject(broken(where, `${seconds(ms)} 안에 오지 않았다: ${what}`)), ms)));
  return Promise.race([work, late])
    .catch((e) => {
      throw e.where ? e : broken(where, `${what}: ${e.message}`);
    })
    .finally(() => clearTimeout(timer));
}

/** 받는 소리. `reset` 뒤의 것만 센다. */
export function ear() {
  let samples = 0;
  let firstAt = 0;
  let wake = () => {};
  return {
    reset() {
      samples = 0;
      firstAt = 0;
    },
    hear(pcm) {
      if (!pcm.some((v) => Math.abs(v) > LOUD)) return;
      firstAt ||= Date.now();
      samples += pcm.length;
      wake();
    },
    get firstAt() {
      return firstAt;
    },
    async enough() {
      while (samples < HEARD_SAMPLES) await new Promise((resolve) => (wake = resolve));
    },
  };
}

let loaded = null;

export async function loadRtc() {
  const [rtc, { default: logging }] = await (loaded ??= Promise.all([import(`${RTC}/index.js`), import(`${RTC}/log.cjs`)])).catch((e) => {
    throw broken('네이티브 모듈', `@livekit/rtc-node 를 읽지 못했다(pnpm install): ${e.message}`);
  });
  // 운영 꼴이 아니면 debug 줄을 쏟는다.
  logging.log.level = 'warn';
  return rtc;
}

/** 읽었으면 한 번만 내린다. 내리면 다시 쓸 수 없어 방을 쓰는 항목이 모두 끝난 뒤에 부른다. */
export async function disposeRtc() {
  if (loaded) await loaded.then(([rtc]) => rtc.dispose()).catch(() => {});
}

/** 서버의 LiveKit 에 닿아 방에 들어가고, 받는 소리를 `heard` 에 모은다. */
export async function join({ rtc, room, heard, url: given, token, signal }) {
  // 시험용 인증서는 rtc-node 가 받지 않는다. 그런 서버는 신호 주소를 STAGING_LIVEKIT_URL 로 준다.
  const url = process.env.STAGING_LIVEKIT_URL || given;
  await within('신호 연결', fetch(url.replace(/^ws/, 'http'), { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) }), 'LIVEKIT_PUBLIC_URL 에 닿기');
  room.on(rtc.RoomEvent.TrackSubscribed, (track) => {
    if (track.kind !== rtc.TrackKind.KIND_AUDIO) return;
    void (async () => {
      for await (const frame of new rtc.AudioStream(track, { sampleRate: RATE, numChannels: 1 })) heard.hear(frame.data);
    })().catch(() => {});
  });
  await within('소리 포트(LiveKit TCP·UDP)', room.connect(url, token, { autoSubscribe: true, dynacast: false }), '방 들어가기');
}

/** 통화가 꺼진 서버면 `{ skip }`, 아니면 단계별 걸린 시간 한 줄. */
export async function voiceCall({ client: c, signal, say = true }) {
  const availability = await c.call('GET', '/v1/calls/availability');
  if (!availability.enabled) return { skip: '서버의 통화가 꺼져 있다' };
  if (availability.blocked === 'voice_unavailable') throw broken('게이트웨이', 'api 가 음성 게이트웨이에 닿지 않는다');

  // voice 의 차례 코드는 읽는 데 1초 넘게 걸린다. `#전화`(say.mjs)는 이 파일을 쓰되 voiceCall 은 부르지 않아 여기서 읽는다.
  const [{ PHRASES }, { GIVE_UP_TEXT }] = await Promise.all([import('../../server/apps/voice/dist/conversation.js'), import('../../server/apps/voice/dist/turn.js')]);
  const rtc = await loadRtc();
  const wav = await readFile(new URL('./call.wav', import.meta.url));
  const speech = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.length));

  const start = c.frames.length;
  const made = await within('게이트웨이·LiveKit 방 만들기', c.call('POST', '/v1/calls'), '통화 만들기');
  const { callId, url, token } = made;
  const room = new rtc.Room();
  const heard = ear();
  let source = null;
  let ended = false;

  /** `from` 뒤의 사건. 그 전에 통화가 끝나면 끝난 까닭을 낸다. */
  async function event(where, from, pick, what, ms) {
    const over = (f) => f.type === 'call.changed' && f.payload.callId === callId && f.payload.status === 'ended';
    const found = await within(where, c.next(from, (f) => (over(f) ? { over: f.payload.endReason } : pick(f)), what), what, ms);
    if (!found.over) return found;
    ended = true;
    throw broken(found.over === 'voice_unavailable' ? '게이트웨이' : where, `통화가 ${found.over} 로 끝났다(${what} 전)`);
  }
  const status = (value) => (f) => f.type === 'call.changed' && f.payload.callId === callId && f.payload.status === value;
  /** 이 통화의 말풍선과 온 때. */
  const bubble = (where, from, role, what, ms) =>
    event(
      where,
      from,
      (f) => f.type === 'message.created' && f.payload.message.role === role && f.payload.message.body.voice?.callId === callId && { text: f.payload.message.body.text, at: Date.now(), next: c.frames.indexOf(f) + 1 },
      what,
      ms,
    );
  /** 모델이 답했는가. 차례가 실패하면 고정 문구가 답 말풍선이 된다. */
  const answered = async (from) => {
    const reply = await bubble('모델', from, 'pickle', '답 말풍선');
    if ([PHRASES.sorry, GIVE_UP_TEXT].some((t) => reply.text?.includes(t))) throw broken('모델', `답 대신 「${reply.text}」`);
    return reply;
  };
  const sound = (where) => within(where, heard.enough(), '답 소리(무음이 아닌 것)');

  try {
    await join({ rtc, room, heard, url, token, signal });
    await event('음성 에이전트(voice)', start, status('active'), '통화 active');

    let from;
    // 마이크 없이: 인식을 뺀 길(에이전트·모델·합성·받는 소리). `say` 를 열지 않은 서버에서는 건너뛴다.
    if (say) {
      from = c.frames.length;
      let typed = null;
      for (let attempt = 1; !typed; attempt += 1) {
        await within('api', c.call('POST', `/__dev/calls/${callId}/say`, { text: '제 말 들려요?' }), 'say(404 면 DEV_VOICE_ALLOW 가 꺼져 있다)');
        // 에이전트가 듣기 시작하기 전에 낸 글은 버려진다. 말풍선이 안 오면 다시 낸다.
        typed = await bubble('음성 에이전트(say 받기)', from, 'user', 'say 의 말풍선', 5000).catch((e) => {
          if (ended || attempt === 3) throw e;
          return null;
        });
      }
      await answered(typed.next);
      await sound('합성·소리 포트(받기)');
    }

    // 소리 파일: 마이크 → 인식 → 모델 → 합성.
    source = new rtc.AudioSource(RATE, 1, 100);
    const track = rtc.LocalAudioTrack.createAudioTrack('mic', source);
    const published = await within('소리 포트(올리기)', room.localParticipant.publishTrack(track, new rtc.TrackPublishOptions({ source: rtc.TrackSource.SOURCE_MICROPHONE })), '마이크 올리기');
    await within('음성 에이전트(voice)', published.waitForSubscription(), '에이전트의 마이크 구독');
    const send = (pcm) => source.captureFrame(new rtc.AudioFrame(pcm, RATE, 1, pcm.length));
    for (let at = 0; at < speech.length; at += FRAME) await send(speech.slice(at, at + FRAME));
    const spokeAt = Date.now();
    heard.reset();
    from = c.frames.length;
    const said = bubble('받아 적기(마이크 소리·게이트웨이 인식)', from, 'user', '받아 적은 말풍선');
    said.catch(() => {});
    for (let n = 0; n < TAIL_FRAMES; n += 1) await send(new Int16Array(FRAME));
    const mine = await said;
    if (!mine.text?.trim()) throw broken('게이트웨이 인식', '받아 적은 글이 비었다');
    const reply = await answered(mine.next);
    await sound('합성·소리 포트(받기)');

    const closing = c.frames.length;
    await within('api', c.call('POST', `/v1/calls/${callId}/end`), '끊기');
    const over = await within('api', c.next(closing, (f) => status('ended')(f) && f.payload, '통화 ended'), '통화 ended');
    ended = true;
    if (over.endReason !== 'user') throw broken('api', `끊었는데 끝난 까닭이 ${over.endReason} 다`);
    // 목표는 명세 07 §4 의 중앙값. 가짜 모델 앞이라 모델의 첫 문장 시간은 빠져 있다.
    return { note: `말 끝 → 글 ${seconds(mine.at - spokeAt)} · 답 글 ${seconds(reply.at - spokeAt)} · 첫 소리 ${seconds(heard.firstAt - spokeAt)} (목표 첫 소리: mac 모델 2.0초 · 모델 다리 3.0초)` };
  } finally {
    if (!ended) await c.call('POST', `/v1/calls/${callId}/end`).catch(() => {});
    await room.disconnect().catch(() => {});
    await source?.close().catch(() => {});
  }
}
