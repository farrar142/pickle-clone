// 쓸 합성을 고른다. 바깥 합성(Edge TTS)과 mac 으로 갈아타기는 여기에 붙는다(명세 07 §10, #514).
import type { CallSettings } from '@pickle/protocol';
import type { TextToSpeech } from '@pickle/voice';

export function selectTextToSpeech(settings: CallSettings, mac: TextToSpeech): TextToSpeech {
  void settings;
  return mac;
}
