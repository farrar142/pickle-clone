// neko v3 의 말과 SDP 처리는 이 파일 안에만 있다. neko 에 보내는 말은 여기에 적은 것이 전부이고,
// neko 의 말 중 offer·`typ host` 후보·끊김 말고는(클립보드·화면·관리·파일·채팅·커서 그림·ICE 서버 목록) 버린다.
import WebSocket from 'ws';
import type { LiveConnection } from '@pickle/protocol';
import { isHostCandidate, stripDataChannel, stripReflexiveCandidates } from './sdp.js';
import type { IceCandidate, InputMessage } from './page/wire.js';
import type { LiveSignaling, SignalingEvents, SignalingSession } from './signaling.js';

const TIMEOUT_MS = 5000;
const LEFT_BUTTON = 1;
const RIGHT_BUTTON = 3;

const address = ({ host, port }: LiveConnection): string => `${host.includes(':') ? `[${host}]` : host}:${port}`;

function nekoMessages(m: InputMessage): Array<[string, object]> {
  switch (m.t) {
    case 'move':
      return [['control/move', { x: m.x, y: m.y }]];
    case 'down':
      return [['control/buttondown', { code: LEFT_BUTTON }]];
    case 'up':
      return [['control/buttonup', { code: LEFT_BUTTON }]];
    case 'menu':
      return [
        ['control/buttondown', { code: RIGHT_BUTTON }],
        ['control/buttonup', { code: RIGHT_BUTTON }],
      ];
    case 'scroll':
      return [['control/scroll', { delta_x: m.dx, delta_y: m.dy, control_key: false }]];
    case 'keydown':
      return [['control/keydown', { keysym: m.keysym }]];
    case 'keyup':
      return [['control/keyup', { keysym: m.keysym }]];
  }
}

export const nekoSignaling: LiveSignaling = {
  async connect(to: LiveConnection, events: SignalingEvents): Promise<SignalingSession> {
    const base = `http://${address(to)}`;
    const login = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'live', password: to.credentials.admin }),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!login.ok) throw new Error(`neko 로그인 ${login.status}`);
    const body = (await login.json()) as { token?: string };
    // 쿠키 인증을 켠 설정이면 토큰이 본문에 없고 쿠키로 온다.
    const auth: Record<string, string> = body.token ? { authorization: `Bearer ${body.token}` } : { cookie: (login.headers.get('set-cookie') ?? '').split(';')[0]! };

    const socket = new WebSocket(`ws://${address(to)}/api/ws`, { headers: auth, handshakeTimeout: TIMEOUT_MS, maxPayload: 1 << 20 });
    let closing = false;
    const emit = (event: string, payload?: object): void => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ event, payload }));
    };
    // neko 는 후보를 offer 보다 먼저 보내기도 한다. 브라우저는 offer 를 걸기 전의 후보를 받지 못하므로 뒤로 미룬다.
    let early: IceCandidate[] | null = [];
    socket.on('message', (raw) => {
      let m: { event?: unknown; payload?: { sdp?: unknown; candidate?: unknown; sdpMid?: string; sdpMLineIndex?: number } };
      try {
        m = JSON.parse(String(raw));
      } catch {
        return;
      }
      const p = m.payload;
      if (m.event === 'signal/provide' || m.event === 'signal/offer') {
        if (typeof p?.sdp !== 'string') return;
        events.offer(stripReflexiveCandidates(stripDataChannel(p.sdp)));
        for (const c of early ?? []) events.candidate(c);
        early = null;
      } else if (m.event === 'signal/candidate') {
        if (typeof p?.candidate !== 'string' || !isHostCandidate(p.candidate)) return;
        const c = { candidate: p.candidate, sdpMid: p.sdpMid, sdpMLineIndex: p.sdpMLineIndex };
        if (early) early.push(c);
        else events.candidate(c);
      } else if (m.event === 'system/disconnect') {
        socket.close();
      }
    });
    socket.on('error', () => {});
    socket.on('close', () => {
      if (!closing) events.closed();
    });
    await new Promise<void>((resolve, reject) => {
      socket.once('open', () => resolve());
      socket.once('error', () => reject(new Error('neko 에 붙지 못했다')));
    });
    emit('signal/request', { video: {}, audio: { disabled: true } });
    emit('control/request');

    return {
      answer: (sdp) => emit('signal/answer', { sdp: stripDataChannel(sdp) }),
      candidate: (c: IceCandidate) => emit('signal/candidate', { candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex }),
      input: (m) => nekoMessages(m).forEach((n) => emit(...n)),
      async close() {
        if (closing) return;
        closing = true;
        emit('control/release');
        socket.close(1000);
        // 영상은 WebSocket 을 닫아도 계속 간다. 로그아웃이 neko 세션과 영상을 지운다.
        await fetch(`${base}/api/logout`, { method: 'POST', headers: auth, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => {});
      },
    };
  },
};
