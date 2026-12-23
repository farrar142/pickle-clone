// 영상 ↔ WebView 화면(CSS px) 좌표. 영상은 화면에 `contain` 으로 놓이고 그 위에 확대·이동이 걸린다.

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

const MAX_ZOOM = 4;
const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

export class View {
  zoom = 1;
  /** 확대한 화면의 왼쪽 위(CSS px, 0 이하). */
  offset: Point = { x: 0, y: 0 };
  screen: Size = { width: 0, height: 0 };
  video: Size = { width: 0, height: 0 };

  /** 영상 1px 이 화면에서 차지하는 px. 크기를 모르면 0. */
  get scale(): number {
    if (!this.video.width || !this.video.height) return 0;
    return Math.min(this.screen.width / this.video.width, this.screen.height / this.video.height) * this.zoom;
  }

  /** 화면의 점 → 영상의 점. 영상 밖이면 `null`. */
  toVideo(x: number, y: number): Point | null {
    const scale = this.scale;
    if (!scale) return null;
    // `contain` 의 여백도 확대와 함께 커진다.
    const fit = scale / this.zoom;
    const vx = ((x - this.offset.x) / this.zoom - (this.screen.width - this.video.width * fit) / 2) / fit;
    const vy = ((y - this.offset.y) / this.zoom - (this.screen.height - this.video.height * fit) / 2) / fit;
    if (vx < 0 || vy < 0 || vx >= this.video.width || vy >= this.video.height) return null;
    return { x: vx, y: vy };
  }

  clampToVideo(p: Point): Point {
    return { x: clamp(p.x, 0, Math.max(0, this.video.width - 1)), y: clamp(p.y, 0, Math.max(0, this.video.height - 1)) };
  }

  zoomAt(factor: number, x: number, y: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const next = clamp(this.zoom * factor, 1, MAX_ZOOM);
    const ratio = next / this.zoom;
    this.zoom = next;
    this.offset = { x: x - (x - this.offset.x) * ratio, y: y - (y - this.offset.y) * ratio };
    this.pan(0, 0);
  }

  pan(dx: number, dy: number): void {
    this.offset = {
      x: clamp(this.offset.x + dx, this.screen.width * (1 - this.zoom), 0),
      y: clamp(this.offset.y + dy, this.screen.height * (1 - this.zoom), 0),
    };
  }

  reset(): void {
    this.zoom = 1;
    this.offset = { x: 0, y: 0 };
  }
}
