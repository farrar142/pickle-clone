// 바깥 합성: Edge TTS(명세 07 §10). 비공식 경로라 연결·토큰은 `msedge-tts` 에 맡기고, 여기서는 mp3 를 PCM16 mono 24kHz 로 푼다.
import { EDGE_DEFAULT_VOICE } from '@pickle/protocol';
import { TTS_SAMPLE_RATE, type TextToSpeech, type Voice } from '@pickle/voice';
import { MPEGDecoder } from 'mpg123-decoder';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

/** 글 하나를 24kHz mono mp3 조각으로. `signal` 이 끊기면 연결을 닫는다. */
export type EdgeMp3Source = (text: string, voice: string, signal: AbortSignal) => AsyncIterable<Uint8Array>;

const VOICES: Voice[] = [
  { id: EDGE_DEFAULT_VOICE, label: '선히' },
  { id: 'ko-KR-InJoonNeural', label: '인준' },
  { id: 'ko-KR-HyunsuMultilingualNeural', label: '현수' },
];

/** SSML 에 넣는 글. `msedge-tts` 는 이스케이프하지 않는다. */
export const escapeSsml = (text: string): string =>
  text
    // XML 이 받지 않는 제어 문자
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const msedgeMp3: EdgeMp3Source = async function* (text, voice, signal) {
  const tts = new MsEdgeTTS({ connectionTimeoutMs: 5_000, synthesisTimeoutMs: 10_000 });
  const stop = () => tts.close();
  signal.addEventListener('abort', stop, { once: true });
  try {
    if (signal.aborted) return;
    await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
    if (signal.aborted) return;
    const { audioStream } = tts.toStream(escapeSsml(text));
    for await (const chunk of audioStream) yield chunk as Uint8Array;
  } finally {
    signal.removeEventListener('abort', stop);
    tts.close();
  }
};

function toPcm16(samples: Float32Array): Int16Array {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i]! * 32767)));
  return pcm;
}

export class EdgeTextToSpeech implements TextToSpeech {
  constructor(private readonly mp3: EdgeMp3Source = msedgeMp3) {}

  async voices(): Promise<Voice[]> {
    return VOICES;
  }

  async *synth(text: string, voice: string | null, signal: AbortSignal): AsyncIterable<Int16Array> {
    // 다른 어댑터의 목소리 id 가 저장돼 있으면 기본 목소리로 말한다.
    const name = VOICES.some((v) => v.id === voice) ? voice! : EDGE_DEFAULT_VOICE;
    const decoder = new MPEGDecoder();
    await decoder.ready;
    try {
      for await (const chunk of this.mp3(text, name, signal)) {
        if (signal.aborted) return;
        const { channelData, samplesDecoded, sampleRate } = decoder.decode(chunk);
        if (samplesDecoded === 0) continue;
        if (sampleRate !== TTS_SAMPLE_RATE) throw new Error(`Edge TTS sample rate ${sampleRate}`);
        yield toPcm16(channelData[0]!);
      }
    } finally {
      decoder.free();
    }
  }
}
