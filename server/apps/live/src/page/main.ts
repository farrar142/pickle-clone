// 화면 페이지: live 와 WebSocket, 컨테이너 영상은 WebRTC(중계로만). 앱과는 `window.pickleLive`·`PickleLiveNative`.
import type { LiveScreenState, PickleLiveNative, PickleLivePage } from '@pickle/protocol';
import { InputController } from './input.js';
import { KEY, NAMED_KEYS } from './keys.js';
import { View } from './view.js';
import type { PageMessage, ServerMessage } from './wire.js';

declare global {
  interface Window {
    pickleLive: PickleLivePage;
    /** `host`: 처음과 바뀔 때. 빈 글은 알 수 없는 화면. */
    PickleLiveNative?: PickleLiveNative & { host?(host: string): void };
  }
}

/** 이만큼 새 프레임이 없으면 멈춘 것으로 알린다. */
const STALL_MS = 3000;
const PING_MS = 10_000;
/** 조합 중이 아닐 때 이보다 길면 textarea 를 비운다. */
const TEXT_KEEP = 200;

const video = document.querySelector('video')!;
const textarea = document.querySelector('textarea')!;
const cursor = document.querySelector<SVGElement>('#cursor')!;

// 토큰은 한 번만 쓴다: 읽고 주소에서 지운다.
const token = location.hash.slice(1);
history.replaceState(null, '', location.pathname);

const socket = new WebSocket(`${location.protocol === 'http:' ? 'ws' : 'wss'}://${location.host}${location.pathname}ws`);
const send = (m: PageMessage): void => {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(m));
};

const view = new View();
const draw = (): void => {
  video.style.transform = `translate(${view.offset.x}px, ${view.offset.y}px) scale(${view.zoom})`;
  const at = input.cursorOnScreen();
  cursor.style.display = at ? 'block' : 'none';
  if (!at) return;
  // 가장자리에서는 끝점을 두고 몸통을 안쪽으로 뒤집는다(밖으로 나가면 보이지 않는다).
  const flipX = at.x > window.innerWidth - cursor.clientWidth ? -1 : 1;
  const flipY = at.y > window.innerHeight - cursor.clientHeight ? -1 : 1;
  cursor.style.transform = `translate(${at.x}px, ${at.y}px) scale(${flipX}, ${flipY})`;
};

const input = new InputController(view, send, {
  viewChanged: draw,
  // 이미 초점이 있어도 다시 준다: 앱에 다녀온 뒤에는 초점이 남아 있어도 자판과 이어지지 않는다.
  keyboard: (open) => {
    textarea.blur();
    if (!open) return;
    // 닫기 전의 글에 새 조합이 이어지지 않게 비우고 연다.
    clearText();
    textarea.focus();
  },
});
window.pickleLive = input;

const measure = (): void => {
  // `screen` 은 자판에 줄지 않는다. 아이폰은 돌려도 `screen.width`·`height` 가 그대로라 방향은 `screen.orientation` 에서 읽는다.
  input.resize({ width: window.innerWidth, height: window.innerHeight }, { width: video.videoWidth, height: video.videoHeight }, window.screen.orientation.type.startsWith('portrait'));
};
addEventListener('resize', measure);
video.addEventListener('resize', measure);
// 방향 값은 `resize` 보다 늦게 바뀔 수 있다.
screen.orientation.addEventListener('change', measure);

let shown: LiveScreenState | null = null;
let host: string | null = null;
let ended = false;
const state = (s: LiveScreenState): void => {
  if (ended || s === shown) return;
  shown = s;
  window.PickleLiveNative?.state(s);
};

let stall: ReturnType<typeof setTimeout> | undefined;
const frame = (): void => {
  clearTimeout(stall);
  state('ready');
  stall = setTimeout(() => state('stalled'), STALL_MS);
  video.requestVideoFrameCallback(frame);
};
video.requestVideoFrameCallback(frame);

let peer: RTCPeerConnection | null = null;
/** 서버의 말은 온 순서로 처리한다(offer 를 다 건 뒤에 candidate). */
let chain: Promise<void> = Promise.resolve();

async function receive(m: ServerMessage): Promise<void> {
  if (m.t === 'ready') {
    peer = new RTCPeerConnection({ iceServers: m.ice, iceTransportPolicy: 'relay' });
    peer.onicecandidate = (e) => e.candidate && send({ t: 'candidate', candidate: e.candidate.toJSON() as { candidate: string } });
    peer.ontrack = (e) => {
      // 소리는 받지 않는다.
      if (e.track.kind !== 'video') return;
      video.srcObject = new MediaStream([e.track]);
      void video.play().catch(() => {});
    };
    peer.onconnectionstatechange = () => peer?.connectionState === 'failed' && state('stalled');
    window.PickleLiveNative?.deadline(Math.floor(m.remainingMs / 1000), m.capped);
  } else if (m.t === 'offer' && peer) {
    await peer.setRemoteDescription({ type: 'offer', sdp: m.sdp });
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    send({ t: 'answer', sdp: answer.sdp! });
  } else if (m.t === 'candidate' && peer) {
    await peer.addIceCandidate(m.candidate);
  } else if (m.t === 'host') {
    // 처음과 바뀔 때만 알린다. 빈 글은 「알 수 없는 화면」.
    if (m.host !== host) window.PickleLiveNative?.host?.((host = m.host));
  } else if (m.t === 'deadline') {
    window.PickleLiveNative?.deadline(Math.floor(m.remainingMs / 1000), m.capped);
  } else if (m.t === 'closed') {
    state(m.reason);
    end();
  }
}

function end(): void {
  ended = true;
  clearTimeout(stall);
  input.stop();
  // 마지막 화면은 남긴다(다시 붙는 동안 앱이 그 위에 「연결하는 중」을 보인다). 원본을 비우면 WebView 가 재생 그림을 덮는다.
  video.pause();
  peer?.close();
  peer = null;
}

const ping = setInterval(() => send({ t: 'ping' }), PING_MS);
socket.onopen = () => send({ t: 'auth', token });
socket.onmessage = (e) => {
  chain = chain.then(() => receive(JSON.parse(String(e.data)) as ServerMessage)).catch(() => state('stalled'));
};
socket.onclose = () => {
  clearInterval(ping);
  void chain.then(() => {
    state('stalled');
    end();
  });
};

// ── textarea: IME 를 받는다 ──
const clearText = (): void => {
  textarea.value = '';
  input.resetText();
};
textarea.addEventListener('input', () => {
  input.text(textarea.value);
});
textarea.addEventListener('compositionend', () => {
  if (textarea.value.length > TEXT_KEEP) clearText();
});
textarea.addEventListener('beforeinput', (e) => {
  // 빈 textarea 의 지우기는 `input` 이 나지 않는다.
  if (textarea.value === '' && e.inputType === 'deleteContentBackward') input.key(KEY.backspace);
});
textarea.addEventListener('keydown', (e) => {
  // 아이폰 자판은 빈 textarea 의 지우기에 `beforeinput` 을 내지 않는다. 막으면 `beforeinput` 이 뒤따르지 않아 두 번 지워지지 않는다.
  if (e.key === 'Backspace' && textarea.value === '' && !e.isComposing) {
    e.preventDefault();
    input.key(KEY.backspace);
    return;
  }
  const k = NAMED_KEYS[e.key];
  if (k === undefined || e.isComposing) return;
  e.preventDefault();
  input.key(k);
  // 커서가 옮겨 가거나 줄이 끝났으니 앞의 글은 더 견주지 않는다.
  clearText();
});
