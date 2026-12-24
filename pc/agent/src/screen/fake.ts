// 가짜 화면: 창과 요소를 데이터로 주고, 한 일을 적고, 사용자 입력·잠금을 사건으로 넣는다.
import type { PressResult, TypeResult, ScreenDriver, ScreenElement, ScreenEvent, ScreenRect, ScreenShot, ScreenWindow } from './driver.js';

export interface FakeWindow extends ScreenWindow {
  elements: ScreenElement[];
}

export class FakeScreen implements ScreenDriver {
  /** 누르기·적기·키·찍기를 한 순서대로. */
  readonly done: unknown[][] = [];
  private readonly listeners = new Set<(event: ScreenEvent) => void>();

  constructor(readonly open: FakeWindow[] = []) {}

  async windows(): Promise<ScreenWindow[]> {
    return this.open.map((w) => {
      const window: ScreenWindow & { elements?: ScreenElement[] } = { ...w };
      delete window.elements;
      return window;
    });
  }

  async tree(window: number): Promise<ScreenElement[]> {
    return this.find(window).elements.map((e) => ({ ...e }));
  }

  async restore(window: number): Promise<void> {
    this.find(window).minimized = false;
    this.done.push(['restore', window]);
  }

  async press(window: number, ref: string): Promise<PressResult> {
    this.element(window, ref);
    this.done.push(['press', window, ref]);
    return 'done';
  }

  async type(window: number, ref: string, text: string, mode: 'insert' | 'replace'): Promise<TypeResult> {
    const element = this.element(window, ref);
    element.value = mode === 'replace' ? text : (element.value ?? '') + text;
    this.done.push(['type', window, ref, text, mode]);
    return { typed: text.length };
  }

  async key(window: number, key: string): Promise<void> {
    this.find(window);
    this.done.push(['key', window, key]);
  }

  async capture(window: number, masked: ScreenRect[]): Promise<ScreenShot> {
    this.find(window);
    this.done.push(['capture', window, masked]);
    return { width: 800, height: 600, left: 0, top: 0, scale: 1, mediaType: 'image/png', data: Buffer.from(`window-${window}`) };
  }

  async click(window: number, x: number, y: number, count: 1 | 2): Promise<void> {
    this.find(window);
    this.done.push(['click', window, x, y, count]);
  }

  async scroll(window: number, at: { ref: string } | { x: number; y: number }, amount: number): Promise<void> {
    this.find(window);
    this.done.push(['scroll', window, at, amount]);
  }

  watch(listener: (event: ScreenEvent) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  emit(event: ScreenEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private find(id: number): FakeWindow {
    const window = this.open.find((w) => w.id === id);
    if (!window) throw new Error('그 창이 없어요.');
    return window;
  }

  private element(window: number, ref: string): ScreenElement {
    const element = this.find(window).elements.find((e) => e.ref === ref);
    if (!element) throw new Error('그 자리가 없어요. 다시 읽어 주세요.');
    return element;
  }
}
