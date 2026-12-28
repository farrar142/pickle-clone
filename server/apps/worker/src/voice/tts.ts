// 쓸 합성을 고른다. 바깥 합성(Edge TTS)이 막히거나 느리면 mac 으로 갈아탄다(명세 07 §10).
import { errorKind } from '@pickle/agent';
import type { CallSettings } from '@pickle/protocol';
import type { TextToSpeech, Voice } from '@pickle/voice';
import { PHRASES } from './conversation.js';
import { EdgeTextToSpeech } from './edge.js';

/** 바깥 합성의 첫 소리를 기다리는 시간. */
export const FIRST_SOUND_MS = 1_500;
/** 첫 소리 뒤에 다음 조각을 기다리는 시간. */
export const STALL_MS = 5_000;

/** 갈아탄 합성까지 실패했다. 통화는 이 이유로 끝난다. */
export class VoiceUnavailableError extends Error {
  readonly code = 'voice_unavailable';
  constructor(cause: unknown) {
    super('voice_unavailable', { cause });
    this.name = 'VoiceUnavailableError';
  }
}

/** 로그에 남기는 문장 종류. 말의 내용은 남기지 않는다. */
export const sentenceKind = (text: string): string => Object.entries(PHRASES).find(([, phrase]) => phrase === text)?.[0] ?? 'sentence';

/** `next()` 를 `ms` 안에서 기다린다. `signal` 이 끊기면 끝난 것으로 본다. */
function nextWithin<T>(iterator: AsyncIterator<T>, ms: number, signal: AbortSignal): Promise<IteratorResult<T>> {
  return new Promise((resolve, reject) => {
    const settle = (done: () => void) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', aborted);
      done();
    };
    const aborted = () => settle(() => resolve({ done: true, value: undefined }));
    const timer = setTimeout(() => settle(() => reject(new Error(`no sound in ${ms}ms`))), ms);
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
    else iterator.next().then((r) => settle(() => resolve(r)), (e: unknown) => settle(() => reject(e)));
  });
}

/** 통화 하나의 합성. 한 번 갈아타면 되돌리지 않으므로 통화마다 새로 만든다. */
export class FallbackTextToSpeech implements TextToSpeech {
  private fellBack = false;

  constructor(
    /** 바깥 합성 그대로. 여기로 만든 것은 늦거나 실패해도 갈아타지 않는다. */
    readonly outside: TextToSpeech,
    private readonly mac: TextToSpeech,
  ) {}

  /** mac 으로 갈아탔다. */
  get switched(): boolean {
    return this.fellBack;
  }

  voices(): Promise<Voice[]> {
    return this.outside.voices();
  }

  async *synth(text: string, voice: string | null, signal: AbortSignal): AsyncIterable<Int16Array> {
    // 읽을 것이 없는 글은 바깥이 소리를 내지 않는다. 실패로 세지 않는다.
    if (!/[\p{L}\p{N}]/u.test(text)) return;
    if (!this.fellBack) {
      const attempt = new AbortController();
      const sounds = this.outside.synth(text, voice, AbortSignal.any([signal, attempt.signal]))[Symbol.asyncIterator]();
      try {
        let heard = false;
        for (;;) {
          const next = await nextWithin(sounds, heard ? STALL_MS : FIRST_SOUND_MS, signal);
          if (signal.aborted) return;
          if (next.done) break;
          heard = true;
          yield next.value;
        }
        if (heard) return;
        throw new Error('no sound');
      } catch (e) {
        if (signal.aborted) return;
        this.fellBack = true;
        console.warn(JSON.stringify({ event: 'voice_tts_fallback', kind: sentenceKind(text), ...errorKind(e) }));
      } finally {
        attempt.abort();
        // 멈춘 흐름을 기다리지 않는다.
        void sounds.return?.().catch(() => {});
      }
    }
    // 바깥의 목소리 id 는 mac 에 없다.
    try {
      yield* this.mac.synth(text, null, signal);
    } catch (e) {
      if (signal.aborted) return;
      throw new VoiceUnavailableError(e);
    }
  }
}

/** 목소리를 정하지 않고 부른 문장도 고른 목소리로 말한다(대행 전화). mac 으로 갈아타면 mac 의 기본 목소리다. */
export function withVoice(tts: TextToSpeech, chosen: string | null): TextToSpeech {
  return { voices: () => tts.voices(), synth: (text, voice, signal) => tts.synth(text, voice ?? chosen, signal) };
}

export function selectTextToSpeech(settings: CallSettings, mac: TextToSpeech, outside: TextToSpeech = new EdgeTextToSpeech()): TextToSpeech {
  return settings.ttsProvider === 'mac' ? mac : new FallbackTextToSpeech(outside, mac);
}
