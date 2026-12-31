// 영상 ↔ WebView 화면(CSS px) 좌표. 영상은 화면에 `contain` 으로 놓이고 그 위에 확대·이동이 걸린다.
// 이동은 영상이 기준이다: 영상이 화면보다 큰 축은 가장자리까지, 작은 축은 가운데.

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

const MAX_ZOOM = 4;
/** 세로 화면에서 처음 보이는 확대. 1280x720 을 가로폭에 맞춘 글은 읽기 어렵다. */
const PORTRAIT_ZOOM = 1.8;
/** 따라갈 때 커서와 화면 가장자리 사이(CSS px). */
const FOLLOW_MARGIN = 48;
const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

/** 한 축의 이동 범위. `margin` 은 확대 전 `contain` 여백, `size` 는 확대 전 영상 길이. */
function place(offset: number, zoom: number, screen: number, size: number, margin: number): number {
  const content = size * zoom;
  if (content <= screen) return (screen - content) / 2 - margin * zoom;
  return clamp(offset, screen - content - margin * zoom, -margin * zoom);
}

export class View {
  zoom = 1;
  /** 확대한 화면의 왼쪽 위(CSS px). */
  offset: Point = { x: 0, y: 0 };
  screen: Size = { width: 0, height: 0 };
  video: Size = { width: 0, height: 0 };
  /** 폰이 세로인가. 화면(WebView) 크기로는 알 수 없다: 자판이 뜨면 세로 폰도 폭이 높이보다 크다. */
  portrait = false;

  /** 확대 전 영상 1px 의 화면 px. 크기를 모르면 0. */
  private get fit(): number {
    if (!this.video.width || !this.video.height) return 0;
    return Math.min(this.screen.width / this.video.width, this.screen.height / this.video.height);
  }

  /** 영상 1px 이 화면에서 차지하는 px. 크기를 모르면 0. */
  get scale(): number {
    return this.fit * this.zoom;
  }

  /** 확대 전 `contain` 여백. */
  private get margin(): Point {
    return { x: (this.screen.width - this.video.width * this.fit) / 2, y: (this.screen.height - this.video.height * this.fit) / 2 };
  }

  /**
   * 화면이나 영상 크기가 바뀌었다. 폭이나 영상이 바뀌면(처음·돌리기) 처음 상태로,
   * 높이만 바뀌면(키보드) 배율과 보던 가운데를 둔다.
   */
  resize(screen: Size, video: Size, portrait = screen.height >= screen.width): void {
    const same = this.scale && portrait === this.portrait && screen.width === this.screen.width && video.width === this.video.width && video.height === this.video.height;
    const scale = this.scale;
    const middle = same ? this.middle() : null;
    this.screen = screen;
    this.video = video;
    this.portrait = portrait;
    if (!middle || !this.fit) return this.reset();
    this.zoom = Math.max(1, scale / this.fit);
    this.lookAt(middle);
  }

  /** 처음 상태: 가로 폰은 영상 전체가 보이게, 세로 폰은 화면 폭의 1.8배로(높이와 상관없이) 가운데. */
  reset(): void {
    this.offset = { x: 0, y: 0 };
    this.zoom = 1;
    if (!this.fit) return;
    this.zoom = this.portrait ? Math.max(1, (PORTRAIT_ZOOM * (this.screen.width / this.video.width)) / this.fit) : 1;
    this.lookAt({ x: this.video.width / 2, y: this.video.height / 2 });
  }

  /** 화면의 점 → 영상의 점. 영상 밖이면 `null`. */
  toVideo(x: number, y: number): Point | null {
    if (!this.scale) return null;
    const p = this.unbounded(x, y);
    if (p.x < 0 || p.y < 0 || p.x >= this.video.width || p.y >= this.video.height) return null;
    return p;
  }

  toScreen(p: Point): Point {
    const m = this.margin;
    return { x: this.offset.x + this.zoom * (m.x + p.x * this.fit), y: this.offset.y + this.zoom * (m.y + p.y * this.fit) };
  }

  /** 지금 화면 가운데에 보이는 영상의 점. */
  middle(): Point {
    return this.clampToVideo(this.unbounded(this.screen.width / 2, this.screen.height / 2));
  }

  isVisible(p: Point): boolean {
    const s = this.toScreen(p);
    return s.x >= 0 && s.y >= 0 && s.x <= this.screen.width && s.y <= this.screen.height;
  }

  clampToVideo(p: Point): Point {
    return { x: clamp(p.x, 0, Math.max(0, this.video.width - 1)), y: clamp(p.y, 0, Math.max(0, this.video.height - 1)) };
  }

  zoomAt(factor: number, x: number, y: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    // 키보드가 올라온 뒤에는 이미 상한을 넘었을 수 있다: 그때는 더 키우지만 않는다.
    const next = clamp(this.zoom * factor, 1, Math.max(MAX_ZOOM, this.zoom));
    const ratio = next / this.zoom;
    this.zoom = next;
    this.offset = { x: x - (x - this.offset.x) * ratio, y: y - (y - this.offset.y) * ratio };
    this.pan(0, 0);
  }

  pan(dx: number, dy: number): void {
    if (!this.fit) return;
    const m = this.margin;
    this.offset = {
      x: place(this.offset.x + dx, this.zoom, this.screen.width, this.video.width * this.fit, m.x),
      y: place(this.offset.y + dy, this.zoom, this.screen.height, this.video.height * this.fit, m.y),
    };
  }

  /** 영상의 점이 가장자리에 닿거나 넘으면 보이는 곳을 옮긴다. */
  follow(p: Point): void {
    const s = this.toScreen(p);
    const shift = (at: number, size: number): number => {
      const edge = Math.min(FOLLOW_MARGIN, size / 2);
      return clamp(at, edge, size - edge) - at;
    };
    this.pan(shift(s.x, this.screen.width), shift(s.y, this.screen.height));
  }

  private lookAt(p: Point): void {
    const s = this.toScreen(p);
    this.pan(this.screen.width / 2 - s.x, this.screen.height / 2 - s.y);
  }

  private unbounded(x: number, y: number): Point {
    const m = this.margin;
    return { x: ((x - this.offset.x) / this.zoom - m.x) / this.fit, y: ((y - this.offset.y) / this.zoom - m.y) / this.fit };
  }
}
