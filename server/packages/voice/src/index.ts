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
export interface VoiceGateway {
  health(): Promise<{ loaded: boolean }>;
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

export type DialResult = 'answered' | 'no_answer' | 'declined' | 'failed';

export interface PhoneDial {
  phoneCallId: string;
  userId: string;
  callId: string;
}

export interface PhoneLine {
  /** 받거나, 거절하거나, 시한(`signal`)까지 안 받을 때까지 기다린다. */
  dial(call: PhoneDial, signal: AbortSignal): Promise<DialResult>;
  hangup(phoneCallId: string): Promise<void>;
  /** 숫자 누르기. 이 조각에는 구현이 없다. */
  sendDtmf?(phoneCallId: string, digits: string): Promise<void>;
}

export * from './gateway.js';
export * from './livekitRooms.js';
