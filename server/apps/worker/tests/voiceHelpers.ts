import type { Clock } from '../src/voice/conversation.js';
import type { SpeechDetector } from '../src/voice/vad.js';

/** 시험이 당기는 시계. */
export class ManualClock implements Clock {
  private at = 0;
  private seq = 0;
  private readonly timers = new Map<number, { due: number; fn: () => void }>();

  private readonly armed: Array<{ ms: number; resolve: () => void }> = [];

  /** `ms` 뒤의 타이머가 걸릴 때까지. */
  waitFor(ms: number): Promise<void> {
    return new Promise((resolve) => this.armed.push({ ms, resolve }));
  }

  now(): number {
    return this.at;
  }

  after(ms: number, fn: () => void): () => void {
    const id = ++this.seq;
    this.timers.set(id, { due: this.at + ms, fn });
    for (const w of this.armed.filter((w) => w.ms === ms)) w.resolve();
    return () => void this.timers.delete(id);
  }

  async advance(ms: number): Promise<void> {
    const until = this.at + ms;
    for (;;) {
      const next = [...this.timers].filter(([, t]) => t.due <= until).sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0];
      if (!next) break;
      this.timers.delete(next[0]);
      this.at = next[1].due;
      next[1].fn();
      await settle();
    }
    this.at = until;
    await settle();
  }
}

/** 걸려 있는 약속들이 풀릴 때까지(바깥 입출력이 없는 순수 시험용). */
export async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** 소리가 있으면 말소리로 본다. */
export const loudness: SpeechDetector = async (window) => (window.some((v) => Math.abs(v) > 0.1) ? 0.9 : 0);

export const tone = (ms: number): Int16Array => new Int16Array(ms * 16).fill(8000);
export const quiet = (ms: number): Int16Array => new Int16Array(ms * 16);
