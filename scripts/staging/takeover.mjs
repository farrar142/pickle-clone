// 「직접 조작」 확인(#369): 가짜 캡차 → 넘기기 카드 → live 화면을 Chromium 으로 열어 풀고 「다 했어요」.
// 일회용 주소·토큰·중계 자격은 던지는 글에도 넣지 않는다.
/* global window, document -- page.evaluate 안은 브라우저에서 돈다 */
import { chromium } from '../../server/apps/api/node_modules/playwright-core/index.mjs';
import { DEV_SHOP_CAPTCHA_WORD } from '../../server/apps/api/dist/dev/devShopFixtures.js';

const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

/**
 * 페이지의 RTCPeerConnection 과 앱에 알리는 말을 모은다. 중계는 `tcp` 면 TCP, 아니면 UDP 하나만 남긴다:
 * 둘 다 두면 어느 쪽이 뽑힐지는 연결 확인이 먼저 끝나는 순서에 달려 있다.
 */
function spy(tcp) {
  const Peer = window.RTCPeerConnection;
  window.probe = { peers: [], states: [], left: [], host: '' };
  window.PickleLiveNative = {
    state: (s) => window.probe.states.push(s),
    host: (h) => (window.probe.host = h),
    deadline: (seconds) => window.probe.left.push({ at: Date.now(), seconds }),
  };
  window.RTCPeerConnection = class extends Peer {
    constructor(config) {
      const only = (s) => ({ ...s, urls: [s.urls].flat().filter((u) => u.includes('transport=tcp') === Boolean(tcp)) });
      super({ ...config, iceServers: config.iceServers.map(only).filter((s) => s.urls.length) });
      window.probe.peers.push(this);
    }
  };
}

/** 고른 ICE 후보 쌍과 받은 영상. */
async function stats() {
  const all = await window.probe.peers.at(-1).getStats();
  const list = [...all.values()];
  const pair = all.get(list.find((s) => s.type === 'transport')?.selectedCandidatePairId);
  const local = all.get(pair?.localCandidateId);
  const inbound = list.find((s) => s.type === 'inbound-rtp' && s.kind === 'video');
  const video = document.querySelector('video');
  return {
    type: local?.candidateType,
    relayProtocol: local?.relayProtocol,
    codec: all.get(inbound?.codecId)?.mimeType,
    received: inbound?.framesReceived ?? 0,
    width: video.videoWidth,
    height: video.videoHeight,
  };
}

/**
 * @param {object} o
 * @param {(name: string) => Promise<any>} o.client 시험 사용자를 만든다
 * @param {string} o.shop 가짜 가게 주소
 * @param {string} o.live live 의 공개 주소
 * @param {boolean} o.tcp UDP 대신 TCP 중계로 확인한다
 * @param {boolean} o.fps 30초씩 받은 fps 를 혼자일 때·다른 작업 컴퓨터가 돌 때 잰다
 * @param {AbortSignal} o.signal
 * @param {object} [o.pageOptions] live 화면을 여는 쪽의 Playwright 옵션(시험용 인증서)
 */
export async function takeover({ client, shop, live, tcp, fps, signal, pageOptions }) {
  const c = await client('takeover');
  const hits = async () => (await fetch(`${shop}/__hits`, { signal })).json();
  const browser = await chromium.launch({ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  const abort = () => void browser.close();
  signal.addEventListener('abort', abort);
  let requestId = null;
  let answered = false;
  try {
    const from = c.say('가짜 캡차 열어');
    const task = await c.created(from, 'task-card', () => true, '캡차 작업');
    // 넘기기는 한 번에 하나라, 자리가 없으면 카드 없이 작업이 끝난다(명세 04 §8). 클라이언트는 거절 까닭을 받지 못한다.
    const card = await Promise.race([
      c.own(from, task.cardId, (p) => p.bundleRef.startsWith('takeover-card@'), '넘기기 카드'),
      c.finished(task.cardId).then(() => {
        throw new Error('넘기기가 거절됐다: 다른 넘기기가 쥐고 있다(아니면 worker 로그의 takeover_screen_not_ready)');
      }),
    ]);
    requestId = card.state.requestId;

    await c.call('POST', `/v1/requests/${requestId}/live-view/prepare`, {});
    // 준비는 앱에 사건으로 오지 않아 앱처럼 되풀이 읽는다(분당 30번 한도).
    let view;
    for (;;) {
      view = await c.call('GET', `/v1/requests/${requestId}/live-view`);
      if (view.status !== 'preparing') break;
      await new Promise((resolve) => setTimeout(resolve, 2000));
      signal.throwIfAborted();
    }
    check(view.status === 'ready', `live-view 가 ${view.status}${view.error ? `(${view.error})` : ''}`);
    check(view.url.startsWith(`${live}/`), 'live-view 의 주소가 STAGING_LIVE_URL 아래가 아니다');

    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, ...pageOptions });
    await page.addInitScript(spy, tcp);
    await page.goto(view.url).catch((e) => {
      // 주소에는 열쇠가 실릴 수 있어 오류의 종류만 남긴다.
      throw new Error(`live 화면이 열리지 않는다(${/net::\w+|Timeout \d+ms|Target [\w ]*closed/.exec(e.message)?.[0] ?? e.name})`);
    });
    await page.waitForFunction(() => document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames > 5, null, { timeout: 30_000 }).catch(async () => {
      const seen = await page.evaluate(() => `${window.probe.states.join(',') || '말 없음'} · ${window.probe.peers.at(-1)?.iceConnectionState ?? '연결 없음'}`);
      throw new Error(`영상이 나오지 않는다(${seen})`);
    });
    const video = await page.evaluate(stats);
    check(video.type === 'relay', `고른 후보가 ${video.type} 다`);
    check(video.relayProtocol === (tcp ? 'tcp' : 'udp'), `중계까지가 ${video.relayProtocol} 다`);
    const notes = [`${video.width}x${video.height} ${video.codec}`, `relay/${video.relayProtocol}`];

    // 컨테이너 화면은 볼 수 없으니, 같은 크기로 같은 쪽을 열어 누를 자리를 잰다.
    const reference = await browser.newPage({ viewport: { width: video.width, height: video.height } });
    await reference.goto(`${shop}/captcha`);
    const at = async (selector) => {
      const box = await reference.locator(selector).boundingBox();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, right: box.x + box.width };
    };
    const spots = { human: await at('input[name=human]'), handle: await at('[data-handle]'), track: await at('.track'), word: await at('input[name=word]') };
    await reference.close();
    await page.setViewportSize({ width: video.width, height: video.height });

    // live 는 어느 화면인지 알기 전의 조작을 버린다.
    await page.waitForFunction(() => window.probe.host, null, { timeout: 15_000 }).catch(() => {
      throw new Error('live 가 화면의 호스트를 알리지 않아 조작이 버려진다');
    });
    const before = await hits();
    await page.evaluate(
      async ({ human, handle, track, word, text }) => {
        const p = window.pickleLive;
        // 손가락처럼 사이를 둔다. 한꺼번에 보내면 컨테이너에서 다음 이동이 앞의 「뗌」을 앞질러 누르기가 끌기가 된다.
        const steps = [
          () => p.tap(human.x, human.y),
          () => p.dragStart(handle.x, handle.y),
          () => p.dragMove(track.right, handle.y),
          () => p.dragEnd(),
          () => p.tap(word.x, word.y),
          () => p.paste(text),
        ];
        for (const step of steps) {
          step();
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      },
      { ...spots, text: DEV_SHOP_CAPTCHA_WORD },
    );
    const solved = async () => ((await hits())['/captcha/ok'] ?? 0) > (before['/captcha/ok'] ?? 0);
    const until = Date.now() + 10_000;
    while (!(await solved())) {
      check(Date.now() < until, '조작이 안 먹는다: 10초 안에 캡차가 풀리지 않았다');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    // 조작은 창(운영 값으로 18초)마다 모아 보고된다. 그 답의 남은 시간이 흐른 만큼보다 많아야 한다.
    await page
      .waitForFunction(
        () => {
          const [first, ...later] = window.probe.left;
          return later.some((l) => l.seconds > first.seconds - (l.at - first.at) / 1000 + 0.5);
        },
        null,
        { timeout: 40_000 },
      )
      .catch(() => {
        throw new Error('조작해도 남은 시간이 늘지 않는다');
      });

    if (fps) notes.push(await measure(page, client, signal));

    await c.call('POST', `/v1/requests/${requestId}/takeover/done`, {});
    answered = true;
    // 페이지는 마지막 화면을 남긴다. 끝난 것은 화면이 아니라 연결로 본다.
    const over = () => window.probe.states.includes('closed') && window.probe.peers.every((p) => p.connectionState === 'closed');
    await page.waitForFunction(over, null, { timeout: 15_000 }).catch(() => {
      throw new Error('「다 했어요」 뒤에도 영상이 끊기지 않는다');
    });
    // 넘겨받은 뒤의 주문 누름은 허락 카드를 거친다.
    const ask = await c.own(from, task.cardId, (p) => p.bundleRef.startsWith('permission-card@'), '주문 허락 카드');
    c.answer(ask.state.requestId, ask.state.options[0].id);
    const state = await c.finished(task.cardId);
    check(state.status === 'succeeded' && !state.declined, `캡차 작업 ${state.status}${state.declined ? '(하지 않고 끝남)' : ''}`);
    check(((await hits())['/done'] ?? 0) > (before['/done'] ?? 0), '피클이 주문을 끝내지 않았다');
    return notes.join(' · ');
  } finally {
    signal.removeEventListener('abort', abort);
    if (requestId && !answered) await c.call('POST', `/v1/requests/${requestId}/takeover/dismiss`, {}).catch(() => {});
    await browser.close();
  }
}

/** 30초 동안 받은 fps: 혼자일 때, 그리고 다른 사용자의 작업 컴퓨터가 하나 더 도는 때. */
async function measure(page, client, signal) {
  const over = async (seconds) => {
    const from = (await page.evaluate(stats)).received;
    const started = Date.now();
    // 재는 구간이다. 기다릴 사건이 없다.
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    signal.throwIfAborted();
    return (((await page.evaluate(stats)).received - from) / ((Date.now() - started) / 1000)).toFixed(1);
  };
  const alone = await over(30);
  const other = await client('takeover-busy');
  const from = other.say('가게 정보 조사해 줘 [오래]');
  const task = await other.created(from, 'task-card', () => true, '다른 작업');
  await other.until(task.cardId, (s) => s.status === 'running', '다른 작업 시작');
  const busy = await over(30);
  const still = (await other.card(task.cardId)).status === 'running';
  return `fps 혼자 ${alone} · 컴퓨터 둘 ${busy}${still ? '' : '(다른 작업이 먼저 끝났다)'}`;
}
