// 화면 페이지 ↔ live 의 말(WebSocket). 원격 화면 서버의 말이 아니다: 그것은 live 의 어댑터(`neko.ts`) 안쪽이다.

export interface IceCandidate {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
}

/** 조작. 좌표는 영상의 px, 스크롤은 휠 칸(양수가 아래·오른쪽), 누른 채 두는 단추는 왼쪽 하나다. */
export type InputMessage =
  | { t: 'move'; x: number; y: number }
  | { t: 'down' }
  | { t: 'up' }
  /** 오른쪽 단추를 한 번 누른다. */
  | { t: 'menu' }
  | { t: 'scroll'; dx: number; dy: number }
  | { t: 'keydown'; keysym: number }
  | { t: 'keyup'; keysym: number };

export type PageMessage =
  | { t: 'auth'; token: string }
  | { t: 'answer'; sdp: string }
  | { t: 'candidate'; candidate: IceCandidate }
  | { t: 'ping' }
  | InputMessage;

export type ServerMessage =
  | { t: 'ready'; ice: Array<{ urls: string[]; username?: string; credential?: string }>; remainingMs: number; capped: boolean }
  | { t: 'offer'; sdp: string }
  | { t: 'candidate'; candidate: IceCandidate }
  /** 앞에 보이는 문서의 호스트. 빈 글은 알 수 없음(입력을 보내지 않는다). */
  | { t: 'host'; host: string }
  | { t: 'deadline'; remainingMs: number; capped: boolean }
  /** 서버가 세션을 끝냈다. 이 말 없이 끊기면 다시 붙으면 된다. */
  | { t: 'closed'; reason: 'closed' | 'replaced' };
