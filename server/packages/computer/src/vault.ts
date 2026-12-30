// 컴퓨터 세션의 비밀 보관 확장(명세 §5·§6·§9). 구현은 #229, 가짜는 `@pickle/computer/testing`.
// 거절은 모두 `BrowserToolError`(모델에게 그대로 주는 글)로 던지고, 글에 값을 싣지 않는다.
import type { FillField, LoginState } from '@pickle/vault';

/** Playwright 가 읽은 프레임의 주소. 페이지 글·스크립트의 답은 쓰지 않는다. */
export interface FrameSite {
  /** `https://{host}[:port]` — 노드에 말하는 `origin`. */
  origin: string;
  /** `URL.hostname`(punycode) */
  host: string;
  /** 맨 위 문서의 호스트 */
  topHost: string;
}

export interface FillTarget {
  /** 여러 칸으로 나뉜 입력은 순서대로. 모두 같은 프레임이어야 한다. */
  refs: string[];
  field: FillField;
  /** 저장한 사이트(프레임 호스트가 같거나 하위여야 한다). 카드는 `null`: `https` 만 본다. */
  sites: string[] | null;
  /** 「일반 입력칸에도 넣기」 */
  allowPlain: boolean;
}

/** 요소 핸들을 잡은 칸. 판정 → 서명 확인 → `release` → `fill` 을 이 핸들로 한다. */
export interface HeldFields {
  readonly site: FrameSite;
  /** 카드 번호·CVC 만: 카드를 넣는 곳의 호스트 체인. 그 밖은 `null`. */
  readonly cardChain: string[] | null;
  /** 프레임 origin 을 다시 비교하고 채운다. 넣은 값은 가리기 대상이 된다. */
  fill(value: string): Promise<void>;
  dispose(): Promise<void>;
}

/** 작업의 `resume` 에 싣는 표시. 값은 담지 않는다. */
export interface VaultMark {
  screenshotBlocked: boolean;
  filledHosts: string[];
}

export interface VaultComputer {
  /** 입력 카드의 사이트: 지금 로그인·입력 화면의 프레임. `https` 가 아니면 던진다. */
  currentSite(): Promise<FrameSite>;
  /** 맨 위 문서가 [host] 일 때 그 페이지가 받아 둔 파비콘(64×64 PNG, base64). 읽지 못하면 `null`. */
  favicon(host: string): Promise<string | null>;
  /** 주소·칸 종류·`sites`·카드 체인이 맞지 않으면 던진다. */
  hold(target: FillTarget): Promise<HeldFields>;
  /** 주어진 등록 도메인의 쿠키와 `localStorage`. */
  exportLoginState(domains: string[]): Promise<Array<{ domain: string; state: LoginState }>>;
  importLoginState(state: LoginState): Promise<void>;
  /** 최상위 탐색(`browser_open`, 클릭, 리다이렉트) 직전에 부른다. 끝난 뒤에 탐색한다. */
  onBeforeNavigate(hook: (url: string) => Promise<void>): void;
  /** 밖으로 나가는 글에서 값을 가린다. 자르기 전에 거친다. */
  redact(text: string): Promise<string>;
  /** 페이지를 읽지 않고 가린다(`onBeforeNavigate` 안에서는 이것만 쓴다). */
  redactRemembered(text: string, domain: string): string;
  /** 입력 카드를 띄운 뒤에는 화면 사진을 거절한다. */
  blockScreenshot(): void;
  mark(): VaultMark;
  restoreMark(mark: VaultMark): void;
}
