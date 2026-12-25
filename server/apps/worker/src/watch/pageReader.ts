// 페이지 열기 어댑터(명세 11 §16): 글만 받아서는 볼 수 없는 페이지를 작업 컴퓨터로 연다.
// 구현은 다음 일(#891)이다. 없으면 지켜보기는 그런 페이지를 「볼 수 없음」으로 멈춘다.
import type { AutomationPausedReason } from '@pickle/protocol';
import type { AutomationRow } from '../automation/contract.js';

export type PageRead =
  /** `body` 는 HTML 이나 글. `url` 은 마지막 주소. */
  | { ok: true; url: string; contentType: string; body: string }
  /** 칸이 없거나 비켰다: 횟수에 세지 않고 다음 차례에 한다. */
  | { ok: false; skipped: true }
  | { ok: false; skipped?: false; pause: AutomationPausedReason };

export interface PageReader {
  /** 누르거나 적지 않는다(다시 로그인은 구현의 몫). 던지면 실패로 센다. */
  open(o: { automation: AutomationRow; url: string }): Promise<PageRead>;
}
