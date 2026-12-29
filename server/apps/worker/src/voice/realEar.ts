// 실제 전화의 듣기: 말을 끊어 받아쓰고 순서대로 쌓는다. 앱 통화의 이어 붙이기·침묵 안내는 쓰지 않는다.
import { TIMING } from './conversation.js';
import { isEcho } from './text.js';
import { END_SILENCE_MS, Segmenter, type SpeechDetector } from './vad.js';

export interface Utterance {
  text: string;
  /** 말소리였던 시간. */
  voicedMs: number;
  startTick: number;
  endTick: number;
  /** 말이 끝난 시각(시계). */
  endedAt: number;
  /** 말 끝을 알아챈 뒤 받아 적은 글이 오기까지. */
  sttMs: number;
  /** 말을 시작할 때 우리가 내던 문장. 없으면 null. */
  over: string | null;
}

export interface EarIo {
  detect: SpeechDetector;
  transcribe(pcm: Int16Array): Promise<string | null>;
  now(): number;
  /** 말·재생의 앞뒤를 가리는 순번. */
  tick(): number;
  /** 지금 내보내는 문장(메아리 거르기). */
  playing(): string | null;
  heard(utterance: Utterance): void;
  failed(e: unknown): void;
}

export class Ear {
  private readonly segmenter: Segmenter;
  private feeding: Promise<void> = Promise.resolve();
  private transcribing: Promise<void> = Promise.resolve();
  private queue: Utterance[] = [];
  private waiters: Array<() => void> = [];
  private current: { startTick: number; over: string | null } | null = null;
  private pending = 0;
  /** 이 순번까지 끝난 말은 세지 않는다. */
  private floor = 0;
  /** 말하는 중인 조각의 말소리 시간. */
  voicedMs = 0;
  onVoice: ((voicedMs: number) => void) | null = null;
  onHeard: ((utterance: Utterance) => void) | null = null;

  constructor(private readonly io: EarIo) {
    this.segmenter = new Segmenter(io.detect, (e) => {
      if (e.type === 'start') {
        this.current = { startTick: io.tick(), over: io.playing() };
        this.voicedMs = 0;
      } else if (e.type === 'voice') {
        this.voicedMs = e.voicedMs;
        this.onVoice?.(e.voicedMs);
        return;
      } else this.ended(e.audio, e.voicedMs);
      this.wake();
    });
  }

  hear(pcm: Int16Array): void {
    this.feeding = this.feeding.then(() => this.segmenter.push(pcm)).catch((e: unknown) => this.io.failed(e));
  }

  /** 상대가 끊었다. 하던 말은 거기서 끝난다. */
  flush(): Promise<void> {
    this.feeding = this.feeding.then(() => this.segmenter.flush());
    return this.feeding;
  }

  private ended(audio: Int16Array, voicedMs: number): void {
    const segment = this.current!;
    this.current = null;
    this.voicedMs = 0;
    if (voicedMs < TIMING.minVoicedMs) return;
    const endTick = this.io.tick();
    const closedAt = this.io.now();
    const endedAt = closedAt - END_SILENCE_MS;
    this.pending += 1;
    this.transcribing = this.transcribing.then(async () => {
      try {
        const text = (await this.io.transcribe(audio))?.trim();
        if (text && !(segment.over && isEcho(text, [segment.over]))) {
          const utterance = { text, voicedMs, startTick: segment.startTick, endTick, endedAt, sttMs: this.io.now() - closedAt, over: segment.over };
          this.queue.push(utterance);
          this.io.heard(utterance);
          this.onHeard?.(utterance);
        }
      } catch (e) {
        this.io.failed(e);
      } finally {
        this.pending -= 1;
        this.wake();
      }
    });
  }

  /** 말하는 중이거나 받아쓰는 중이다. */
  get busy(): boolean {
    return this.current !== null || this.pending > 0;
  }

  /** 쌓인 말을 하나로 합쳐 꺼낸다. */
  take(): Utterance | null {
    const list = this.queue.filter((u) => u.endTick > this.floor);
    this.queue = [];
    if (!list.length) return null;
    const last = list.at(-1)!;
    return { text: list.map((u) => u.text).join(' '), voicedMs: Math.max(...list.map((u) => u.voicedMs)), startTick: list[0]!.startTick, endTick: last.endTick, endedAt: last.endedAt, sttMs: last.sttMs, over: list[0]!.over };
  }

  /** 지금까지 끝난 말을 버린다. */
  skip(): void {
    this.floor = this.io.tick();
    this.queue = [];
  }

  wake(): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) resolve();
  }

  changed(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /** 받아쓰기까지 끝날 때까지. */
  async idle(): Promise<void> {
    await this.feeding;
    await this.transcribing;
  }
}
