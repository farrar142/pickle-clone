import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import type { PairPollResponse, PairStartResponse } from './api.js';
import { appRevokeMessage, type PcAppView } from './screen.js';
import { CLOSE, INLINE_RESULT_LIMIT, toCall, WS_PATH, type AgentFrame, type PcResult, type ServerFrame } from './messages.js';
import type { PcRuntime } from './runtime.js';
import {
  capMessage, connectMessage, newPairCode, pairCodeHash, pairMac, pairMessage, pairPcMacMessage, pairPhoneMacMessage, pairPollMessage, publicKeyText, sameMac, signByPc, verifyByPhone,
  type SignedCap,
} from './signing.js';

/** 등록이 끝난 PC 가 저장하는 것. `baseUrl` 은 서버 주소(`https://…`). */
export interface Registration {
  baseUrl: string;
  pcId: string;
  privateKey: KeyObject;
  name: string;
  userId: string;
  displayName: string;
  phonePublicKey: string;
  cap: SignedCap;
}

export interface Pairing {
  pcId: string;
  /** 창에 띄우는 16자. 서버에는 보내지 않는다. */
  code: string;
  expiresAt: number;
  /** 한 번 묻는다. 아직 승인 전이면 null. 앱의 증명이 코드와 맞지 않으면 던진다. */
  poll(): Promise<Registration | null>;
}

export class PairingError extends Error {
  constructor(readonly code: string) {
    super(`PC 등록 실패: ${code}`);
  }
}

async function checked(response: Response): Promise<unknown> {
  const body = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
  if (!response.ok) throw new PairingError(body?.error?.code ?? `http_${response.status}`);
  return body;
}

/** 열쇠 쌍과 코드를 만들고 서버에 등록 대기를 올린다(명세 08 §5). */
export async function startPairing({ baseUrl, version, now = Date.now }: { baseUrl: string; version: string; now?: () => number }): Promise<Pairing> {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pcPublicKey = publicKeyText(publicKey);
  const code = newPairCode();
  const codeHash = pairCodeHash(code);
  const started = (await checked(
    await fetch(`${baseUrl}/v1/pc/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ codeHash, pcPublicKey, pcMac: pairMac(code, pairPcMacMessage(pcPublicKey)), signature: signByPc(privateKey, pairMessage(codeHash, pcPublicKey)), version }),
    }),
  )) as PairStartResponse;
  const { pcId, expiresAt } = started;
  return {
    pcId,
    code,
    expiresAt,
    async poll() {
      const timestamp = now();
      const answer = (await checked(
        await fetch(`${baseUrl}/v1/pc/pair/${pcId}`, { headers: { 'x-pc-timestamp': String(timestamp), 'x-pc-signature': signByPc(privateKey, pairPollMessage(pcId, timestamp)) } }),
      )) as PairPollResponse;
      if (answer.status !== 'approved') return null;
      const { userId, displayName, phonePublicKey, phoneMac, cap, name } = answer;
      const claim = { pcId, pcPublicKey, phonePublicKey, userId, displayName };
      // 코드를 모르는 서버는 다른 폰 열쇠를 끼울 수 없다.
      if (!sameMac(phoneMac, pairMac(code, pairPhoneMacMessage(claim)))) throw new PairingError('bad_phone_mac');
      if (cap.cap.pcId !== pcId || cap.cap.userId !== userId || !verifyByPhone(phonePublicKey, capMessage(cap.cap), cap.signature)) throw new PairingError('bad_cap');
      return { baseUrl, pcId, privateKey, name, userId, displayName, phonePublicKey, cap };
    },
  };
}

export interface PcLink {
  /** 접속이 받아들여지면 풀리고, 그 전에 닫히면 거절된다. */
  ready: Promise<void>;
  /** 닫힌 까닭. `revoked` 면 PC 는 저장한 열쇠를 지운다. */
  closed: Promise<{ code: number; revoked: boolean }>;
  close(): void;
}

/** 화면 조작(명세 10 §12). 서버가 안다고 할 때만 새 프레임을 보낸다. */
export interface PcScreenHost {
  available(): Promise<boolean>;
  apps(): PcAppView[];
  revoke(appId: string): void;
  /** 손을 뗐다·잠겼다·멈추기를 눌렀다. 듣기 시작하면 아직 기다리는 것부터 다시 알린다. */
  subscribe?(listener: (type: 'screen_idle' | 'screen_locked' | 'screen_stopped', taskId: string) => void): () => void;
}

/** 접속 한 번. 끊기면 다시 붙는 것은 부르는 쪽이 한다(결과는 `runtime` 이 쥐고 있어 다시 온 요청에 답한다). */
export function connectPc(registration: Registration, runtime: PcRuntime, version: string, screen?: PcScreenHost): PcLink {
  const { baseUrl, pcId, privateKey } = registration;
  const socket = new WebSocket(`${baseUrl.replace(/^http/, 'ws')}${WS_PATH}?pc=${pcId}`);
  let revoked = false;
  let onReady = (): void => {};
  let onFail: (e: Error) => void = () => {};
  const ready = new Promise<void>((resolve, reject) => {
    onReady = resolve;
    onFail = reject;
  });
  ready.catch(() => {});
  const closed = new Promise<{ code: number; revoked: boolean }>((resolve) => {
    socket.addEventListener('close', (e) => {
      onFail(new Error(`닫힘 ${e.code}`));
      resolve({ code: e.code, revoked: revoked || e.code === CLOSE.revoked });
    });
  });
  socket.addEventListener('error', () => {});
  let unsubscribe: (() => void) | undefined;
  let unhalt: (() => void) | undefined;
  socket.addEventListener('close', () => {
    unsubscribe?.();
    unhalt?.();
  });

  const send = (frame: AgentFrame) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
  };

  async function answer(id: string, uploadId: string, result: PcResult): Promise<void> {
    const body = JSON.stringify(result);
    if (Buffer.byteLength(body, 'utf8') <= INLINE_RESULT_LIMIT) return send({ type: 'response', id, result });
    await fetch(`${baseUrl}/v1/pc/uploads/${uploadId}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body });
  }

  socket.addEventListener('message', (event) => {
    const frame = JSON.parse(String(event.data)) as ServerFrame;
    if (frame.type === 'challenge') send({ type: 'auth', pcId, version, signature: signByPc(privateKey, connectMessage(pcId, frame.nonce)) });
    else if (frame.type === 'ready') {
      if (frame.cap) runtime.acceptCap(frame.cap);
      if (frame.screen) {
        // PC 에서 멈춘 일은 서버도 멈춘다. 화면 도구가 아닌 일도 같은 알림을 쓴다.
        unhalt ??= runtime.onHalted((taskId) => send({ type: 'screen_stopped', taskId }));
        if (screen) {
          void screen.available().then((available) => send({ type: 'screen_capability', available }), () => {});
          unsubscribe ??= screen.subscribe?.((type, taskId) => send({ type, taskId }));
        }
      }
      onReady();
    } else if (frame.type === 'cap') runtime.acceptCap(frame.cap);
    else if (frame.type === 'revoked') revoked = true;
    else if (frame.type === 'cancel') runtime.cancel(frame.id);
    else if (frame.type === 'release') runtime.endTask(frame.taskId);
    else if (frame.type === 'apps_list' && screen) send({ type: 'apps', id: frame.id, apps: screen.apps() });
    else if (frame.type === 'app_revoke' && screen) {
      screen.revoke(frame.appId);
      send({ type: 'app_revoked', id: frame.id, appId: frame.appId, signature: signByPc(privateKey, appRevokeMessage(pcId, frame.appId, frame.nonce)) });
    } else if (frame.type === 'request' && !revoked) {
      // 올리기가 실패하면 답이 없는 것과 같다: 서버가 다시 붙을 때 다시 묻는다.
      void runtime.handle(toCall(frame)).then((result) => answer(frame.id, frame.uploadId, result)).catch(() => socket.close());
    }
  });

  return { ready, closed, close: () => socket.close() };
}
