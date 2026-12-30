// 페이지 열기 어댑터(명세 11 §16): 글만 받아서는 볼 수 없는 페이지를 작업 컴퓨터로 연다. 구현은 `computerReader.ts`.
// 없으면 지켜보기는 그런 페이지를 「볼 수 없음」으로 멈춘다.
import type { AutomationPausedReason, AutomationWaiting } from '@pickle/protocol';
import type { AutomationRow } from '@pickle/core/base/automationContract.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';

type Read =
  /** `body` 는 HTML 이나 글. `url` 은 마지막 주소. */
  | { ok: true; url: string; contentType: string; body: string }
  /** 칸이 없거나 비켰다: 횟수에 세지 않고 다음 차례에 한다. */
  | { ok: false; skipped: true }
  /** 페이지가 2xx 가 아닌 답을 냈다. */
  | { ok: false; skipped?: false; status: number }
  /** 저장한 로그인을 쓸 수 없어 풀릴 때까지 기다린다. */
  | { ok: false; skipped?: false; waiting: AutomationWaiting }
  | { ok: false; skipped?: false; pause: AutomationPausedReason };

/** `login` 은 이 열기에서 로그인·인증 화면을 만났다. */
export type PageRead = Read & { login?: boolean };

export interface PageReader {
  /** 그 주소를 덮는 저장 로그인이 있다. */
  hasLogin(deps: FeatureDeps, o: { automation: AutomationRow; url: string }): Promise<boolean>;
  /**
   * 한 번 열어 쓴다. `load` 를 다시 부르면 같은 열기에서 새로 고친다. 로그인 화면이면 한 번만 다시 로그인한다.
   * `fresh` 면 남겨 둔 로그인 상태를 되살리지 않는다.
   * 컴퓨터를 쓰는 job 밖이면 `NeedsComputer` 를, 그 밖의 실패는 그대로 던져 다음 차례에 다시 한다.
   */
  visit<T>(deps: FeatureDeps, o: { automation: AutomationRow; url: string; fresh?: boolean }, use: (load: () => Promise<PageRead>) => Promise<T>): Promise<T>;
}
