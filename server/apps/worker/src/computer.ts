import type { ToolOutcome, VaultComputer } from '@pickle/computer';

/** 작업 하나가 쓰는 컴퓨터(브라우저·파일). 작업이 끝나면 `close()` 로 내린다. */
export interface ComputerSession {
  run(tool: string, input: unknown, ctx: { seq: number }): Promise<ToolOutcome>;
  close(): Promise<void>;
  /** 컨테이너가 아직 있는가. 없으면 항상 있다고 본다. */
  alive?(): Promise<boolean>;
  /** 비밀 보관 확장. 없으면 비밀 도구를 쓸 수 없다. */
  vault?: VaultComputer;
}

/** 작업마다 컴퓨터를 하나 연다. 실제 구현은 launcher 와 CDP 로 붙고, 시험은 가짜를 끼운다. */
export interface ComputerProvider {
  open(o: { taskId: string; userId: string }): Promise<ComputerSession>;
  /** 세션을 못 받고 끝난 작업의 뒷정리(여는 도중 멈춘 경우 등). */
  cleanup?(o: { taskId: string }): Promise<void>;
}

/** 컴퓨터가 연결되지 않은 배포: 작업은 `computer_unavailable` 로 닫힌다. */
export const unavailableComputer: ComputerProvider = {
  open: async () => {
    throw new Error('컴퓨터가 연결되어 있지 않다');
  },
};
