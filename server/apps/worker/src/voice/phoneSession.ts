// `kind=phone` 통화의 대화: 첫마디·따로 만든 문맥·`ask_owner`·`end_call`·결과(명세 07 §8, #519).
// 음성 에이전트(#511)는 방에 들어간 뒤 통화 종류가 phone 이면 이것에 넘긴다.
import type { RoomSession, SpeechToText, TextToSpeech } from '@pickle/voice';
import type { CallTurnDeps } from './turn.js';

export interface PhoneSessionDeps extends CallTurnDeps {
  stt: SpeechToText;
  tts: TextToSpeech;
}

export async function runPhoneSession(deps: PhoneSessionDeps, call: { userId: string; callId: string }, room: RoomSession): Promise<void> {
  void deps;
  void call;
  await room.leave();
}
