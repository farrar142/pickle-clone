// 시험용 스텁(명세 07 §14).
import { TTS_SAMPLE_RATE, type DialRequest, type DialResult, type PhoneLine, type RealtimeTransport, type RoomSession, type SpeechToText, type SttSession, type TextToSpeech, type Voice, type VoiceGateway, type VoiceHealth } from './index.js';

/** 넣은 글을 그대로 낸다. `say` 로 넣어 두면 다음 `end()` 가 그 글을 낸다. */
export class StubSpeechToText implements SpeechToText {
  private readonly script: string[] = [];

  say(text: string): void {
    this.script.push(text);
  }

  async open(): Promise<SttSession> {
    const finals: Array<(text: string) => void> = [];
    let closed = false;
    return {
      push: () => {},
      end: () => {
        if (closed) return;
        const text = this.script.shift() ?? '';
        for (const listener of finals) listener(text);
      },
      onPartial: () => {},
      onFinal: (listener) => void finals.push(listener),
      onError: () => {},
      close: () => void (closed = true),
    };
  }
}

/** 글 길이만큼의 무음(글자당 0.1초)을 내고 글을 기록한다. */
export class StubTextToSpeech implements TextToSpeech {
  readonly spoken: string[] = [];

  constructor(private readonly list: Voice[] = [{ id: 'stub', label: '시험' }]) {}

  async voices(): Promise<Voice[]> {
    return this.list;
  }

  async *synth(text: string, _voice: string | null, signal: AbortSignal): AsyncIterable<Int16Array> {
    this.spoken.push(text);
    for (let i = 0; i < text.length && !signal.aborted; i++) yield new Int16Array(TTS_SAMPLE_RATE / 10);
  }
}

export class StubVoiceGateway implements VoiceGateway {
  loaded = false;
  /** 게이트웨이의 자리 수와 쓰는 수. 비우면 알리지 않는다. */
  maxSessions?: number;
  sessions?: number;
  async health(): Promise<VoiceHealth> {
    return { loaded: this.loaded, maxSessions: this.maxSessions, sessions: this.sessions };
  }
  async load(): Promise<void> {
    this.loaded = true;
  }
}

interface Member {
  participant: Array<(identity: string, joined: boolean) => void>;
  audio: Array<(pcm: Int16Array, identity: string) => void>;
  status: Array<(identity: string, status: string) => void>;
}

/** 프로세스 안 되돌림: 한 사람이 `play` 한 소리를 같은 방의 다른 사람이 `onAudio` 로 받는다(표본율은 바꾸지 않는다). */
export class LoopbackTransport implements RealtimeTransport {
  private readonly rooms = new Map<string, Map<string, Member>>();
  private readonly statuses = new Map<string, string>();

  /** SIP 참가자의 `sip.callStatus` 를 바꾼다. */
  setCallStatus(room: string, identity: string, status: string): void {
    this.statuses.set(`${room}/${identity}`, status);
    for (const m of this.rooms.get(room)?.values() ?? []) for (const l of m.status) l(identity, status);
  }

  async createRoom(room: string): Promise<void> {
    if (!this.rooms.has(room)) this.rooms.set(room, new Map());
  }

  async token(room: string, identity: string): Promise<string> {
    return `loopback:${room}:${identity}`;
  }

  async deleteRoom(room: string): Promise<void> {
    const members = this.rooms.get(room);
    if (!members) return;
    for (const identity of [...members.keys()]) this.remove(members, identity);
    this.rooms.delete(room);
  }

  async join(room: string, identity: string): Promise<RoomSession> {
    await this.createRoom(room);
    const members = this.rooms.get(room)!;
    const me: Member = { participant: [], audio: [], status: [] };
    for (const other of members.values()) for (const l of other.participant) l(identity, true);
    members.set(identity, me);
    return {
      participants: () => [...members.keys()].filter((i) => i !== identity),
      onParticipant: (listener) => void me.participant.push(listener),
      onAudio: (listener) => void me.audio.push(listener),
      callStatus: (other) => this.statuses.get(`${room}/${other}`),
      onCallStatus: (listener) => void me.status.push(listener),
      play: async (frames, signal) => {
        let played = 0;
        for await (const frame of frames) {
          if (signal.aborted || members.get(identity) !== me) break;
          for (const [other, m] of members) if (other !== identity) for (const l of m.audio) l(frame, identity);
          played += frame.length;
        }
        return played;
      },
      leave: async () => {
        if (members.get(identity) === me) this.remove(members, identity);
      },
    };
  }

  private remove(members: Map<string, Member>, identity: string): void {
    members.delete(identity);
    for (const other of members.values()) for (const l of other.participant) l(identity, false);
  }
}

/** 정해 둔 대본대로 받는다. 대본이 떨어지면 받는다. */
export class ScriptedPhoneLine implements PhoneLine {
  readonly dialed: DialRequest[] = [];
  readonly digits: string[] = [];
  hungUp = 0;

  constructor(private readonly results: DialResult[] = []) {}

  async dial(call: DialRequest): Promise<DialResult> {
    this.dialed.push(call);
    return this.results.shift() ?? { kind: 'answered', participantIdentity: call.userId };
  }

  async hangup(): Promise<void> {
    this.hungUp += 1;
  }

  async sendDtmf(digit: string): Promise<void> {
    this.digits.push(digit);
  }
}
