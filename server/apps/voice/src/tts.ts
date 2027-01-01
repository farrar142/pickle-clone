// 쓸 합성을 고른다. 바깥 합성(Edge TTS)이 막히거나 느리면 mac 으로 갈아탄다(명세 07 §10).
import { errorKind } from '@pickle/agent';
import { EDGE_LANGUAGE_VOICES, type CallSettings } from '@pickle/protocol';
import type { TextToSpeech, Voice } from '@pickle/voice';
import { PHRASES } from './conversation.js';
import { EdgeTextToSpeech } from '@pickle/voice/edge';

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

/** 바깥 합성이 안 된 까닭. 오류 글에는 주소·토큰이 섞일 수 있어 정해진 이름만 남긴다. */
function fallbackReason(e: unknown, heard: boolean): string {
  const message = e instanceof Error ? e.message : String(e);
  const status = /Unexpected server response: (\d{3})/.exec(message)?.[1];
  if (status) return `http_${status}`;
  if (/^no sound in/.test(message)) return heard ? 'stall_timeout' : 'first_sound_timeout';
  if (message === 'no sound') return 'no_sound';
  if (/connection timed out/.test(message)) return 'connect_timeout';
  if (/synthesis timed out/.test(message)) return 'synthesis_timeout';
  if (/closed before|not open/.test(message)) return 'closed';
  if (/WebSocket error/.test(message)) return 'socket';
  if (/sample rate/.test(message)) return 'sample_rate';
  return 'unknown';
}

/**
 * 흘러나오는 합성을 받는 대로 쌓는다. `read` 는 처음부터 읽고 아직 안 온 조각은 기다린다.
 */
export function bufferedSound(source: AsyncIterable<Int16Array>) {
  const frames: Int16Array[] = [];
  let ended = false;
  let waiting: Array<() => void> = [];
  const wake = () => {
    const list = waiting;
    waiting = [];
    for (const resolve of list) resolve();
  };
  const changed = () => new Promise<void>((resolve) => waiting.push(resolve));
  /** 다 받은 소리. 합성이 실패하면 던진다. */
  const all = (async () => {
    try {
      for await (const frame of source) {
        frames.push(frame);
        wake();
      }
      return frames;
    } finally {
      ended = true;
      wake();
    }
  })();
  all.catch(() => {});
  return {
    all,
    /** 첫 조각이 왔거나 끝날 때까지. */
    async first(): Promise<void> {
      while (!frames.length && !ended) await changed();
      if (!frames.length) await all;
    },
    async *read(): AsyncIterable<Int16Array> {
      for (let i = 0; ; i++) {
        while (i >= frames.length && !ended) await changed();
        if (i >= frames.length) break;
        yield frames[i]!;
      }
      await all;
    },
  };
}

/** 이 통화의 합성이 mac 으로 갈아탔다. */
export const hasSwitched = (tts: TextToSpeech): boolean => (tts as { switched?: boolean }).switched === true;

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
      let heard = false;
      const started = Date.now();
      try {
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
        console.warn(JSON.stringify({ event: 'voice_tts_fallback', kind: sentenceKind(text), reason: fallbackReason(e, heard), heard, afterMs: Date.now() - started, ...errorKind(e) }));
      } finally {
        attempt.abort();
        // 멈춘 흐름을 기다리지 않는다.
        void sounds.return?.().catch(() => {});
      }
    }
    // mac 에 없는 말은 한국어 목소리로 읽지 않고 글로 이어 가게 끝낸다.
    if (Object.values(EDGE_LANGUAGE_VOICES).includes(voice ?? '')) throw new VoiceUnavailableError(new Error('no_language_voice'));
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
  return {
    voices: () => tts.voices(),
    synth: (text, voice, signal) => tts.synth(text, voice ?? chosen, signal),
    get switched() {
      return hasSwitched(tts);
    },
  } as TextToSpeech;
}

export function selectTextToSpeech(settings: CallSettings, mac: TextToSpeech, outside: TextToSpeech = new EdgeTextToSpeech()): TextToSpeech {
  return settings.ttsProvider === 'mac' ? mac : new FallbackTextToSpeech(outside, mac);
}
