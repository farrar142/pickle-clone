// 말 끝 알아채기(명세 07 §4). 창마다의 말소리 확률(Silero)을 받아 말의 시작·끝을 가른다.
import { fileURLToPath } from 'node:url';

/** Silero 16kHz 의 창 크기(32ms). */
export const VAD_WINDOW = 512;
const RATE = 16_000;
const ms = (samples: number): number => (samples * 1000) / RATE;

/** 창 하나(-1~1)의 말소리 확률. 앞 창의 상태를 이어 쓰므로 통화마다 하나씩 만든다. */
export type SpeechDetector = (window: Float32Array) => Promise<number>;

export type SegmentEvent =
  | { type: 'start' }
  /** 말하는 중. `voicedMs` 는 지금까지 말소리였던 시간. */
  | { type: 'voice'; voicedMs: number }
  | { type: 'end'; audio: Int16Array; voicedMs: number };

const START_PROB = 0.5;
const KEEP_PROB = 0.35;
/** 이만큼(96ms) 이어지면 말이 시작된 것으로 본다. */
const START_WINDOWS = 3;
/** 말 끝을 가르는 침묵. */
export const END_SILENCE_MS = 600;
const END_SILENCE = (END_SILENCE_MS * RATE) / 1000;
/** 시작을 알아채기 전의 소리(0.32초)도 말에 넣는다. */
const PREROLL_WINDOWS = 10;
/** 게이트웨이는 한 말의 마지막 60초까지만 듣는다. */
const MAX_WINDOWS = (60 * RATE) / VAD_WINDOW;

export class Segmenter {
  private rest = new Int16Array(0);
  private before: Int16Array[] = [];
  private speech: Int16Array[] | null = null;
  private candidates = 0;
  private voiced = 0;
  private silent = 0;

  constructor(
    private readonly detect: SpeechDetector,
    private readonly emit: (event: SegmentEvent) => void,
  ) {}

  /** 겹쳐 부르지 않는다. */
  async push(pcm: Int16Array): Promise<void> {
    const all = new Int16Array(this.rest.length + pcm.length);
    all.set(this.rest);
    all.set(pcm, this.rest.length);
    let at = 0;
    for (; at + VAD_WINDOW <= all.length; at += VAD_WINDOW) await this.window(all.slice(at, at + VAD_WINDOW));
    this.rest = all.slice(at);
  }

  private async window(samples: Int16Array): Promise<void> {
    const prob = await this.detect(Float32Array.from(samples, (v) => v / 32768));
    if (!this.speech) {
      this.before.push(samples);
      if (this.before.length > PREROLL_WINDOWS + START_WINDOWS) this.before.shift();
      this.candidates = prob >= START_PROB ? this.candidates + 1 : 0;
      if (this.candidates < START_WINDOWS) return;
      this.speech = this.before;
      this.before = [];
      this.voiced = START_WINDOWS * VAD_WINDOW;
      this.silent = 0;
      this.emit({ type: 'start' });
      return;
    }
    if (this.speech.push(samples) > MAX_WINDOWS) this.speech.shift();
    if (prob >= KEEP_PROB) {
      this.silent = 0;
      this.voiced += VAD_WINDOW;
      this.emit({ type: 'voice', voicedMs: ms(this.voiced) });
      return;
    }
    this.silent += VAD_WINDOW;
    if (this.silent >= END_SILENCE) this.flush();
  }

  /** 말하는 중이면 거기서 끝낸다(음소거로 소리가 끊긴 때). */
  flush(): void {
    const speech = this.speech;
    if (!speech) return;
    this.speech = null;
    this.candidates = 0;
    const audio = new Int16Array(speech.length * VAD_WINDOW);
    speech.forEach((w, i) => audio.set(w, i * VAD_WINDOW));
    this.emit({ type: 'end', audio, voicedMs: ms(this.voiced) });
  }
}

/** Silero VAD(v5, `assets/silero_vad.onnx`). 모델은 프로세스에서 한 번 읽고, 통화마다 상태를 새로 둔다. */
export async function loadSileroVad(): Promise<() => SpeechDetector> {
  // 네이티브 바이너리가 glibc 에만 있어 음성 이미지에서만 불러온다.
  const { InferenceSession, Tensor } = await import('onnxruntime-node');
  const session = await InferenceSession.create(fileURLToPath(new URL('../../assets/silero_vad.onnx', import.meta.url)), {
    interOpNumThreads: 1,
    intraOpNumThreads: 1,
    executionMode: 'sequential',
  });
  const CONTEXT = 64;
  const sr = new Tensor('int64', BigInt64Array.from([BigInt(RATE)]));
  return () => {
    let state = new Float32Array(2 * 1 * 128);
    const input = new Float32Array(CONTEXT + VAD_WINDOW);
    return async (window) => {
      input.copyWithin(0, VAD_WINDOW);
      input.set(window, CONTEXT);
      const out = await session.run({ input: new Tensor('float32', input.slice(), [1, input.length]), state: new Tensor('float32', state, [2, 1, 128]), sr });
      state = Float32Array.from(out.stateN!.data as Float32Array);
      return (out.output!.data as Float32Array)[0]!;
    };
  };
}
