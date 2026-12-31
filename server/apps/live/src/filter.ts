// 조작 거르기(명세 §4). 페이지의 말은 정해진 꼴만 받고, 누른 것을 기억해 끊길 때 뗀다. 내용은 기록하지 않는다.
import { allowedKeysym } from './page/keys.js';
import type { InputMessage, PageMessage } from './page/wire.js';

export const MAX_MESSAGE_BYTES = 16 * 1024;
const MAX_INPUTS_PER_SECOND = 200;
const MAX_HELD_KEYS = 16;
const MAX_COORDINATE = 8191;
const MAX_SCROLL_STEPS = 10;
const MAX_TOKEN = 200;

const int = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** 알려진 말을 아는 칸만 남겨 돌려준다. 그 밖은 `null`. */
export function parsePageMessage(raw: string): PageMessage | null {
  let m: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== 'object') return null;
    m = v as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (m.t) {
    case 'auth':
      return typeof m.token === 'string' && m.token && m.token.length <= MAX_TOKEN ? { t: 'auth', token: m.token } : null;
    case 'answer':
      return typeof m.sdp === 'string' ? { t: 'answer', sdp: m.sdp } : null;
    case 'candidate': {
      const c = m.candidate as { candidate?: unknown; sdpMid?: unknown; sdpMLineIndex?: unknown } | null | undefined;
      if (!c || typeof c.candidate !== 'string') return null;
      return {
        t: 'candidate',
        candidate: {
          candidate: c.candidate,
          sdpMid: typeof c.sdpMid === 'string' ? c.sdpMid : null,
          sdpMLineIndex: int(c.sdpMLineIndex, 0, 16) ? c.sdpMLineIndex : null,
        },
      };
    }
    case 'ping':
    case 'down':
    case 'up':
    case 'menu':
      return { t: m.t };
    case 'move':
      return int(m.x, 0, MAX_COORDINATE) && int(m.y, 0, MAX_COORDINATE) ? { t: 'move', x: m.x, y: m.y } : null;
    case 'scroll':
      return int(m.dx, -MAX_SCROLL_STEPS * 100, MAX_SCROLL_STEPS * 100) && int(m.dy, -MAX_SCROLL_STEPS * 100, MAX_SCROLL_STEPS * 100)
        ? { t: 'scroll', dx: clampSteps(m.dx), dy: clampSteps(m.dy) }
        : null;
    case 'keydown':
    case 'keyup':
      return typeof m.keysym === 'number' && allowedKeysym(m.keysym) ? { t: m.t, keysym: m.keysym } : null;
    default:
      return null;
  }
}

const clampSteps = (v: number): number => Math.min(MAX_SCROLL_STEPS, Math.max(-MAX_SCROLL_STEPS, v));

export class InputGate {
  private button = false;
  private readonly keys = new Set<number>();
  private windowStart = 0;
  private count = 0;

  /**
   * `send` 는 컨테이너로 보낼 것인가, `activity` 는 마감을 늘리는 조작인가.
   * 뗌은 누른 것만 보내고 한도에 걸리지 않는다(눌린 채 남지 않게).
   */
  pass(m: InputMessage, now = Date.now()): { send: boolean; activity: boolean } {
    const no = { send: false, activity: false };
    const yes = { send: true, activity: true };
    if (m.t === 'up') {
      if (!this.button) return no;
      this.button = false;
      return yes;
    }
    if (m.t === 'keyup') return this.keys.delete(m.keysym) ? yes : no;
    if (now - this.windowStart >= 1000) {
      this.windowStart = now;
      this.count = 0;
    }
    if (++this.count > MAX_INPUTS_PER_SECOND) return no;
    if (m.t === 'move') return { send: true, activity: this.button };
    if (m.t === 'down') {
      if (this.button) return no;
      this.button = true;
    } else if (m.t === 'keydown') {
      if (!this.keys.has(m.keysym) && this.keys.size >= MAX_HELD_KEYS) return no;
      this.keys.add(m.keysym);
    } else if (m.t === 'menu') {
      if (this.button) return no;
    } else if (m.dx === 0 && m.dy === 0) {
      return no;
    }
    return yes;
  }

  /** 누른 것을 모두 떼는 말. */
  release(): InputMessage[] {
    const out: InputMessage[] = [...this.keys].map((keysym) => ({ t: 'keyup', keysym }));
    if (this.button) out.push({ t: 'up' });
    this.keys.clear();
    this.button = false;
    return out;
  }
}
