// `window.pickleLive` 와 textarea 의 글을 조작 말로 바꾼다. DOM 을 모른다.
import type { LivePointerMode, PickleLivePage } from '@pickle/protocol';
import { KEY, keysymFor } from './keys.js';
import { textDiff } from './text.js';
import type { Point, Size, View } from './view.js';
import type { InputMessage } from './wire.js';

/** 휠 한 칸에 해당하는 영상 px. */
const SCROLL_STEP = 50;
const PASTE_MAX = 500;

export class InputController implements PickleLivePage {
  private mode: LivePointerMode = 'direct';
  private cursor: Point | null = null;
  private drag: Point | null = null;
  private wheel: Point = { x: 0, y: 0 };
  private typed = '';

  constructor(
    private readonly view: View,
    private readonly send: (m: InputMessage) => void,
    private readonly ui: { viewChanged(): void; keyboard(open: boolean): void },
  ) {}

  setMode(mode: LivePointerMode): void {
    this.mode = mode === 'trackpad' ? 'trackpad' : 'direct';
    this.keepCursorInView();
    this.ui.viewChanged();
  }

  /** 그릴 커서의 화면 자리. 트랙패드 모드가 아니면 없다. */
  cursorOnScreen(): Point | null {
    if (this.mode !== 'trackpad' || !this.view.scale) return null;
    return this.view.toScreen(this.cursor ?? this.view.middle());
  }

  /** 화면 크기가 바뀌었다(돌리기·키보드). */
  resize(screen: Size, video: Size, portrait?: boolean): void {
    // 자판이 올라와 낮아지면 누른 곳(입력하는 칸) 주변을 보이게 옮긴다.
    const lower = screen.width === this.view.screen.width && screen.height < this.view.screen.height;
    this.view.resize(screen, video, portrait);
    if (this.cursor && (lower || this.mode === 'trackpad')) this.view.follow(this.cursor);
    this.ui.viewChanged();
  }

  tap(x: number, y: number): void {
    if (!this.aim(x, y)) return;
    this.send({ t: 'down' });
    this.send({ t: 'up' });
  }

  rightTap(x: number, y: number): void {
    if (this.drag || !this.aim(x, y)) return;
    this.send({ t: 'menu' });
  }

  dragStart(x: number, y: number): void {
    if (this.drag || !this.aim(x, y)) return;
    this.drag = { x, y };
    this.send({ t: 'down' });
  }

  dragMove(x: number, y: number): void {
    if (!this.drag) return;
    if (this.mode === 'trackpad') {
      this.moveCursor(x - this.drag.x, y - this.drag.y);
    } else {
      const scale = this.view.scale;
      const p = this.view.toVideo(x, y);
      // 영상 밖으로 끌면 가장자리에 붙인다(슬라이더 끝).
      if (scale) this.moveTo(p ?? this.view.clampToVideo({ x: this.cursor!.x + (x - this.drag.x) / scale, y: this.cursor!.y + (y - this.drag.y) / scale }));
    }
    this.drag = { x, y };
  }

  dragEnd(): void {
    if (!this.drag) return;
    this.drag = null;
    this.send({ t: 'up' });
  }

  /** 두 손가락 쓸기. */
  swipe(x: number, y: number, dx: number, dy: number): void {
    if (!this.view.scale) return;
    // 확대한 화면은 먼저 보이는 곳을 옮기고, 가장자리에서 남은 거리만 원격 화면을 스크롤한다.
    const before = this.view.offset;
    this.view.pan(dx, dy);
    const moved = { x: this.view.offset.x - before.x, y: this.view.offset.y - before.y };
    if (moved.x || moved.y) {
      this.keepCursorInView();
      this.ui.viewChanged();
      dx -= moved.x;
      dy -= moved.y;
    }
    if (dx || dy) this.scroll(x, y, dx, dy);
  }

  scroll(x: number, y: number, dx: number, dy: number): void {
    const scale = this.view.scale;
    if (!scale || !this.aim(x, y)) return;
    // dx·dy 는 손가락이 움직인 거리다: 위로 밀면(dy<0) 아래로 스크롤한다.
    this.wheel = { x: this.wheel.x - dx / scale, y: this.wheel.y - dy / scale };
    const steps = { x: Math.trunc(this.wheel.x / SCROLL_STEP), y: Math.trunc(this.wheel.y / SCROLL_STEP) };
    if (!steps.x && !steps.y) return;
    this.wheel = { x: this.wheel.x - steps.x * SCROLL_STEP, y: this.wheel.y - steps.y * SCROLL_STEP };
    this.send({ t: 'scroll', dx: steps.x, dy: steps.y });
  }

  moveCursor(dx: number, dy: number): void {
    const scale = this.view.scale;
    if (!scale) return;
    const from = this.cursor ?? this.view.middle();
    this.moveTo(this.view.clampToVideo({ x: from.x + dx / scale, y: from.y + dy / scale }));
  }

  zoom(factor: number, x: number, y: number): void {
    this.view.zoomAt(factor, x, y);
    if (this.mode === 'trackpad' && this.cursor) this.view.follow(this.cursor);
    this.ui.viewChanged();
  }

  pan(dx: number, dy: number): void {
    this.view.pan(dx, dy);
    this.ui.viewChanged();
  }

  center(): void {
    this.view.reset();
    this.keepCursorInView();
    this.ui.viewChanged();
  }

  keyboard(open: boolean): void {
    this.ui.keyboard(open);
  }

  /** 앱이 500자 이내를 초당 50자씩 나눠 부른다. 여기서는 바로 보낸다. */
  paste(text: string): void {
    for (const char of [...text.replace(/\r\n?/g, '\n')].slice(0, PASTE_MAX)) {
      const k = keysymFor(char);
      if (k !== null) this.key(k);
    }
  }

  /** textarea 의 지금 값. 직전 값과 달라진 부분만 보낸다. */
  text(value: string): void {
    const { erase, insert } = textDiff(this.typed, value);
    this.typed = value;
    for (let i = 0; i < erase; i++) this.key(KEY.backspace);
    for (const char of insert) {
      const k = keysymFor(char);
      if (k !== null) this.key(k);
    }
  }

  /** textarea 를 비웠다(보낼 것 없이 기준만 바꾼다). */
  resetText(): void {
    this.typed = '';
  }

  key(keysym: number): void {
    this.send({ t: 'keydown', keysym });
    this.send({ t: 'keyup', keysym });
  }

  /** 연결이 끝났다: 누른 상태를 버린다. */
  stop(): void {
    this.drag = null;
  }

  /** 보이는 곳을 옮긴 뒤 커서가 밖에 있으면 가운데로 데려온다(보던 곳을 두고). 다음 조작 때 컨테이너도 따라온다. */
  private keepCursorInView(): void {
    if (this.mode === 'trackpad' && this.cursor && !this.view.isVisible(this.cursor)) this.cursor = this.view.middle();
  }

  /** 직접 모드는 그 점으로, 트랙패드 모드는 커서 자리로. 누를 곳이 없으면 거짓. */
  private aim(x: number, y: number): boolean {
    if (!this.view.scale) return false;
    const p = this.mode === 'trackpad' ? (this.cursor ?? this.view.middle()) : this.view.toVideo(x, y);
    if (!p) return false;
    this.moveTo(p);
    return true;
  }

  private moveTo(p: Point): void {
    this.cursor = p;
    this.send({ t: 'move', x: Math.round(p.x), y: Math.round(p.y) });
    if (this.mode !== 'trackpad') return;
    this.view.follow(p);
    this.ui.viewChanged();
  }
}
