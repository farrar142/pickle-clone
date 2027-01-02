import type { NaverSetup, NaverSetupUrls, PageProbe, PressGate, ToolOutcome, VaultComputer, UploadFile, GuardOptions } from '@pickle/computer';
import type { TakeoverTarget } from '../task/takeover.js';

/** 작업 하나가 쓰는 컴퓨터(브라우저·파일). 작업이 끝나면 `close()` 로 내린다. */
export interface ComputerSession {
  run(tool: string, input: unknown, ctx: { seq: number; gate?: PressGate; file?: UploadFile }): Promise<ToolOutcome>;
  /** 파일을 받을 칸이 어느 사이트의 것인지. 없으면 파일을 올릴 수 없다. */
  uploadTarget?(ref: unknown): Promise<{ host: string; to: string | null }>;
  close(): Promise<void>;
  /** 컨테이너가 아직 있는가. 없으면 항상 있다고 본다. */
  alive?(): Promise<boolean>;
  /** 지금 기다리는 자리(로그용 고정 이름). 값·주소는 담지 않는다. */
  waitingAt?(): string;
  /** 비밀 보관 확장. 없으면 비밀 도구를 쓸 수 없다. */
  vault?: VaultComputer;
  /** 코드가 페이지를 열어 보는 것(명세 11 §9). */
  probe?: PageProbe;
  /** 네이버 메일 설정 스크립트(명세 21 §10). 모델 도구가 아니다. */
  setup?(urls: NaverSetupUrls): NaverSetup;
  /** 화면을 사용자에게 넘기는 데 드는 것. 없으면 넘길 수 없다. */
  takeover?: TakeoverTarget;
  /** 코드가 주소를 여는 것(MCP 연결 작업의 인가 주소). 모델 도구가 아니고 주소는 어디에도 남기지 않는다. */
  navigate?(url: string): Promise<void>;
}

/** MCP 연결 작업의 화면(명세 23 §6·§7): 돌아오는 주소를 가로채고 사설·내부 주소를 막고, 주소의 쿼리는 모델에게 주지 않는다. */
export type LoginScreen = Required<Pick<GuardOptions, 'capture' | 'deny'>>;

/** 컨테이너는 준비됐는데 붙는 쪽이 제 한도 안에 돌아오지 않았다. 던지는 쪽이 컨테이너를 이미 지웠다. */
export class ComputerStuckError extends Error {
  constructor(readonly at: string) {
    super(`컴퓨터에 붙다가 멈췄다(${at})`);
    this.name = 'ComputerStuckError';
  }
}

/** 작업마다 컴퓨터를 하나 연다. 실제 구현은 launcher 와 CDP 로 붙고, 시험은 가짜를 끼운다. */
export interface ComputerProvider {
  /** `busyWaitMs`: 칸이 다 찼을 때 여기서 기다릴 한도. 부르는 쪽이 job 을 미룰 수 있으면 0 을 준다. */
  open(o: { taskId: string; userId: string; busyWaitMs?: number; login?: LoginScreen }): Promise<ComputerSession>;
  /** 세션을 못 받고 끝난 작업의 뒷정리(여는 도중 멈춘 경우 등). */
  cleanup?(o: { taskId: string }): Promise<void>;
}

/** 컴퓨터가 연결되지 않은 배포: 작업은 `computer_unavailable` 로 닫힌다. */
export const unavailableComputer: ComputerProvider = {
  open: async () => {
    throw new Error('컴퓨터가 연결되어 있지 않다');
  },
};
