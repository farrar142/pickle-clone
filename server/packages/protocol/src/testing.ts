// 넷째 조각의 가짜: live 시험의 api, api 시험의 중계. 값은 시험용 가짜 문자열만 넣는다.
import type { IceServer, LiveActivityRequest, LiveDeadline, LiveInternalApi, LiveSessionRequest, LiveSessionResponse, MediaRelay } from './live.js';

export class FakeMediaRelay implements MediaRelay {
  readonly issued: Array<{ userId: string; requestId: string; expiresAt: Date }> = [];

  async issue(o: { userId: string; requestId: string; expiresAt: Date }): Promise<IceServer[]> {
    this.issued.push(o);
    return [{ urls: ['turn:turn.example.test:3478'], username: `${Math.floor(o.expiresAt.getTime() / 1000)}:${o.userId}.${o.requestId}`, credential: 'fake-credential' }];
  }
}

export class FakeLiveApi implements LiveInternalApi {
  /** 토큰 → 다음 `openSession` 의 답. 한 번 쓰면 없어진다. */
  readonly tokens = new Map<string, LiveSessionResponse>();
  readonly activities: LiveActivityRequest[] = [];
  /** 보던 연결이 끊겼다고 알린 요청. */
  readonly lefts: string[] = [];
  /** `activity` 의 답. `null` 은 세션이 끝났다. */
  deadline: LiveDeadline | null = { remainingMs: 600_000, capped: false };

  async openSession({ token }: LiveSessionRequest): Promise<LiveSessionResponse | null> {
    const session = this.tokens.get(token) ?? null;
    this.tokens.delete(token);
    return session;
  }

  async activity(req: LiveActivityRequest): Promise<LiveDeadline | null> {
    this.activities.push(req);
    return this.deadline;
  }

  async left({ requestId }: { requestId: string }): Promise<void> {
    this.lefts.push(requestId);
  }
}
