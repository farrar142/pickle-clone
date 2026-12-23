// 컨테이너 쪽 신호·조작(명세 §10 `LiveSignaling`). 지금 구현은 `neko.ts`.
import type { LiveConnection } from '@pickle/protocol';
import type { IceCandidate, InputMessage } from './page/wire.js';

export interface SignalingEvents {
  offer(sdp: string): void;
  candidate(c: IceCandidate): void;
  /** 컨테이너 쪽이 먼저 끊었다. */
  closed(): void;
}

export interface SignalingSession {
  answer(sdp: string): void;
  candidate(c: IceCandidate): void;
  input(m: InputMessage): void;
  /** 조작 권한을 놓고 끊는다. 앞 영상도 끊겨야 한다. */
  close(): Promise<void>;
}

export interface LiveSignaling {
  connect(to: LiveConnection, events: SignalingEvents): Promise<SignalingSession>;
}
