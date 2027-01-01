/**
 * 연결을 열지 못했다. `locked`: 접근이 꺼져 있다(앱을 열면 된다). `reconnect`: 다시 연결해야 한다.
 * `gone`: 없거나 끊는 중. `error`: 구글·비밀 보관의 일시 오류.
 */
export class ConnectionClosed extends Error {
  constructor(readonly reason: 'locked' | 'reconnect' | 'gone' | 'error') {
    super(`connection ${reason}`);
    this.name = 'ConnectionClosed';
  }
}

