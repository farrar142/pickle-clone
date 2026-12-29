// 통화의 바깥 것들이 꽂히는 모양(명세 07 §14). 실제 어댑터는 쓰는 앱에, 시험용 스텁은 `./testing` 에 있다.

/** 인식에 넣는 소리: PCM16 mono 16kHz. */
export const STT_SAMPLE_RATE = 16_000;
/** 합성이 내는 소리: PCM16 mono 24kHz. 다른 꼴(mp3 등)을 내는 어댑터는 풀어서 낸다. */
export const TTS_SAMPLE_RATE = 24_000;

export interface SttSession {
  push(pcm: Int16Array): void;
  /** 한 말이 끝났다. `onFinal` 이 한 번 온다(알아들은 것이 없으면 빈 글). 세션은 이어 쓴다. */
  end(): void;
  onPartial(listener: (text: string) => void): void;
  /** `noSpeech` 는 말이 아닌 소리라 글을 비운 것이다(옛 게이트웨이는 주지 않는다). */
  onFinal(listener: (text: string, noSpeech?: boolean) => void): void;
  onError(listener: (error: Error) => void): void;
  close(): void;
}

export interface SpeechToText {
  open(lang: string): Promise<SttSession>;
}

export interface Voice {
  id: string;
  label: string;
}

export interface TextToSpeech {
  /** 한국어로 들을 만한 목소리만. */
  voices(): Promise<Voice[]>;
  /** `voice` 가 null 이면 어댑터의 기본 목소리. `signal` 이 끊기면 흐름을 멈춘다. */
  synth(text: string, voice: string | null, signal: AbortSignal): AsyncIterable<Int16Array>;
}

/** 음성 게이트웨이의 상태·올리기. api 가 통화를 만들 때 쓴다. */
export interface VoiceHealth {
  loaded: boolean;
  /** 게이트웨이의 자리 수(`VOICE_MAX_SESSIONS`)와 지금 쓰는 수. */
  maxSessions?: number;
  sessions?: number;
}

export interface VoiceGateway {
  health(): Promise<VoiceHealth>;
  /** 인식은 늘 올린다. `tts` 는 mac 목소리로 시작하는 통화만 참이다(갈아탈 때는 첫 합성 요청이 올린다). */
  load(opts: { tts: boolean }): Promise<void>;
}

/** 방 안의 이름. 방 이름은 통화 id 다. */
export const AGENT_IDENTITY = 'agent';
export const userIdentity = (userId: string): string => `user:${userId}`;

export interface RoomSession {
  /** 나 말고 방에 있는 사람. */
  participants(): string[];
  onParticipant(listener: (identity: string, joined: boolean) => void): void;
  /** 남이 낸 소리(PCM16 mono 16kHz). */
  onAudio(listener: (pcm: Int16Array, identity: string) => void): void;
  /** 내 소리(PCM16 mono 24kHz)를 내보낸다. 실제로 내보낸 표본 수를 돌려준다(끼어들면 `signal` 로 끊는다). */
  play(frames: AsyncIterable<Int16Array>, signal: AbortSignal): Promise<number>;
  leave(): Promise<void>;
  /** 전화 숫자 누르기(SIP DTMF data). */
  sendDtmf?(digit: string): Promise<void>;
  /** SIP 참가자의 `sip.callStatus`(`ringing`·`active`·`hangup`…). */
  callStatus?(identity: string): string | undefined;
  onCallStatus?(listener: (identity: string, status: string) => void): void;
}

/** 방 만들기·토큰·지우기. api 는 이것만 쓴다. */
export interface RoomService {
  createRoom(room: string): Promise<void>;
  /** 앱에 주는 토큰. 마이크 내기와 듣기만 되고 data 는 보낼 수 없다. */
  token(room: string, identity: string): Promise<string>;
  deleteRoom(room: string): Promise<void>;
}

export interface RealtimeTransport extends RoomService {
  join(room: string, identity: string): Promise<RoomSession>;
}

export interface DialRequest {
  phoneCallId: string;
  userId: string;
  callId: string;
  room: string;
  /** 실제 전화에만 있다(숫자만). 연습 전화는 앱 참가자를 기다린다. */
  number?: string;
  /** 울림 한도. */
  ringSeconds: number;
  /** 응답부터의 최대 통화 시간. */
  maxSeconds: number;
}

export type DialResult =
  | { kind: 'answered'; participantIdentity: string }
  | { kind: 'no_answer' | 'declined' }
  | { kind: 'failed'; reason: 'unknown_number' | 'auth' | 'capacity' | 'network' };

/** 통화 하나에 하나를 만든다. */
export interface PhoneLine {
  /** 받거나, 거절하거나, 시한(`signal`)까지 안 받을 때까지 기다린다. `answered` 는 참가자가 있는 것이 아니라 받은 것이다. */
  dial(call: DialRequest, signal: AbortSignal): Promise<DialResult>;
  hangup(): Promise<void>;
  /** 숫자 한 자리 누르기(`0-9*#`). */
  sendDtmf?(digit: string): Promise<void>;
}

/** 업체마다 다른 것만 여기에 둔다. 통화 세션·한도·화면은 업체를 모른다. */
export interface Carrier {
  readonly name: 'koreaaitel' | 'fake';
  /** 발신 트렁크. 음성은 SRTP 를 요구한다. */
  outboundTrunk(sip: { host: string; port: number; username: string; password: string; number: string }): { address: string; username: string; password: string; number: string };
  /** 발신번호 표기. */
  callerId(number: string): string;
  /** 연결되지 않은 SIP 응답(Q.850 이 있으면 함께)의 뜻. */
  outcome(sipStatus: number, q850?: number): Exclude<DialResult, { kind: 'answered' }>;
  /** 과금 올림 단위(초). */
  readonly billingUnitSeconds: number;
  /** 걸어 온 전화의 SIP 헤더 → 참가자 속성 이름(트렁크의 `headers_to_attributes`). */
  readonly inboundHeaders: Readonly<Record<string, string>>;
}

export * from './gateway.js';
export * from './livekitRooms.js';
export * from './livekitWebhook.js';
export * from './practiceLine.js';
export * from './sip.js';
