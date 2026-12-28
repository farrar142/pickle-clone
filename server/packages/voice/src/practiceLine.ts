// 연습 전화의 회선(명세 14 §13): 상대는 앱 참가자다. 받기(`pickedUp`)를 누르고 방에 들어오면 `answered` 다.
import type { DialRequest, DialResult, PhoneLine, RoomSession } from './index.js';

const NETWORK: DialResult = { kind: 'failed', reason: 'network' };

export interface PracticeLineDeps {
  room: Pick<RoomSession, 'participants' | 'onParticipant'>;
  identity: string;
  /** 앱에서 받기를 눌렀다. */
  pickedUp: Promise<void>;
  /** 받고 나서 방에 들어올 때까지. */
  joinMs: number;
  after(ms: number, fn: () => void): () => void;
}

export class PracticeLine implements PhoneLine {
  constructor(private readonly deps: PracticeLineDeps) {}

  async dial(_call: DialRequest, signal: AbortSignal): Promise<DialResult> {
    const { room, identity, pickedUp, joinMs, after } = this.deps;
    const stopped = new Promise<void>((resolve) => (signal.aborted ? resolve() : signal.addEventListener('abort', () => resolve(), { once: true })));
    await Promise.race([pickedUp, stopped]);
    if (signal.aborted) return NETWORK;
    const answered: DialResult = { kind: 'answered', participantIdentity: identity };
    if (room.participants().includes(identity)) return answered;
    let done!: (result: DialResult) => void;
    const joined = new Promise<DialResult>((resolve) => (done = resolve));
    const cancel = after(joinMs, () => done(NETWORK));
    room.onParticipant((who, here) => {
      if (who === identity && here) done(answered);
    });
    void stopped.then(() => done(NETWORK));
    try {
      return await joined;
    } finally {
      cancel();
    }
  }

  /** 방은 통화를 닫으며 지운다. */
  async hangup(): Promise<void> {}
}
