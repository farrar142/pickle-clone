// 윈도우 화면 조작의 어댑터(명세 10 §3). 판정은 여기서 받은 사실만 보고, 실제 구현과 `FakeScreen` 을 갈아 끼운다.
import type { ScreenKey, ScreenTypeMode } from '@pickle/pc-protocol';

export type ScreenRect = [x: number, y: number, width: number, height: number];

/** 창을 가진 프로그램의 사실. 신원(§4)은 판정이 여기서 만든다. */
export interface ProgramFacts {
  /** 실행 파일 전체 경로. */
  path: string;
  /** 프로세스 이름(`notepad`). */
  processName: string;
  /** 파일이 스스로 적은 이름. */
  name: string;
  /** 파일에 박힌 원래 파일 이름. 파일 이름을 바꿔도 남는다. */
  originalName?: string;
  signature: 'valid' | 'none' | 'invalid';
  /** 서명자 이름 전체. */
  signer?: string;
  /** 스토어·꾸러미 앱. */
  packageFamily?: string;
  /** 서명 없는 파일의 해시. */
  sha256?: string;
}

export interface ScreenWindow {
  id: number;
  processId: number;
  /** 프로세스 ID 를 다시 쓴 것을 가른다. */
  processStartedAt: number;
  title: string;
  className: string;
  program: ProgramFacts;
  integrity: 'low' | 'medium' | 'high';
  minimized: boolean;
  /** 다른 가상 화면에 있다. */
  elsewhere: boolean;
}

export interface ScreenElement {
  ref: string;
  /** UI Automation 의 종류(`Button`·`Edit`). */
  type: string;
  name: string;
  depth: number;
  rect: ScreenRect;
  value?: string;
  automationId?: string;
  help?: string;
  password?: boolean;
  enabled: boolean;
  /** 누를 수 있다(Invoke·Select·Toggle·ExpandCollapse). */
  pressable: boolean;
  selected?: boolean;
  focused?: boolean;
  defaultButton?: boolean;
}

/** 창 하나의 그림. 긴 변은 `SHOT_EDGE` 까지 줄인다. */
export interface ScreenShot {
  width: number;
  height: number;
  /** 창의 왼쪽 위(화면 좌표)와 줄인 비율. 그림 좌표를 화면 좌표로 되돌릴 때 쓴다. */
  left: number;
  top: number;
  scale: number;
  mediaType: 'image/png' | 'image/jpeg';
  data: Buffer;
}

export const SHOT_EDGE = 1568;

/** 창을 찍지 못한 까닭. */
export class CaptureRefused extends Error {
  constructor(readonly why: 'protected' | 'minimized' | 'blank' | 'unmaskable') {
    super(
      { protected: '이 창은 화면 캡처를 막아 두었어요.', minimized: '최소화한 창은 찍지 못해요.', blank: '창이 검게만 찍혀요. 요소 읽기를 쓰세요.', unmaskable: '가릴 곳의 자리를 알 수 없어 찍지 않았어요.' }[why],
    );
  }
}

export type ScreenEvent =
  /** 우리가 넣지 않은 키·단추·휠·움직임. */
  | { type: 'userInput' }
  /** 잠금·UAC 로 기본 데스크톱을 벗어났거나 돌아왔다. */
  | { type: 'desktop'; available: boolean };

export interface ScreenReader {
  windows(): Promise<ScreenWindow[]>;
  tree(window: number): Promise<ScreenElement[]>;
  /** `masked`(화면 좌표)와 창의 비밀번호 칸을 검게 칠해 찍는다. */
  capture(window: number, masked: ScreenRect[]): Promise<ScreenShot>;
}

export interface ScreenDriver extends ScreenReader {
  press(window: number, ref: string): Promise<void>;
  type(window: number, ref: string, text: string, mode: ScreenTypeMode): Promise<void>;
  key(window: number, key: ScreenKey): Promise<void>;
  click(window: number, x: number, y: number, count: 1 | 2): Promise<void>;
  scroll(window: number, at: { ref: string } | { x: number; y: number }, amount: number): Promise<void>;
  /** 돌려받은 함수로 그만 듣는다. */
  watch(listener: (event: ScreenEvent) => void): () => void;
}
