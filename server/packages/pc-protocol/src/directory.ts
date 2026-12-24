import type { PcCall, PcResult } from './messages.js';

/** worker 가 PC 를 보는 이음새. 구현은 `WsPcDirectory`(`@pickle/events`, api 를 거친다)와 `FakePcDirectory`(시험). */
export interface PcDirectory {
  list(userId: string): Promise<PcSummary[]>;
  /** 답이 올 때까지 기다린다. PC 가 꺼져 있으면 바로 `offline`, `timeoutMs` 를 넘기면 `timeout`(PC 는 계속 돌 수 있다). */
  send(userId: string, pcId: string, call: PcCall, options: { timeoutMs: number }): Promise<PcReply>;
  /** 멈추기: PC 가 프로세스 나무를 끝낸다. 기다리던 `send` 는 PC 의 답으로 끝난다. */
  cancel(userId: string, pcId: string, callId: string): Promise<void>;
  /** 일이 끝났다: 그 일이 붙은 내 탭에서 뗀다. 답은 없고, 꺼진 PC 는 스스로 뗀 상태다(명세 08 §6 「붙고 떼기」). */
  release(userId: string, pcId: string, taskId: string): Promise<void>;
}

export interface PcSummary {
  id: string;
  name: string;
  online: boolean;
  lastSeenAt: Date | null;
  version: string;
  /** PC 프로그램이 화면을 다룰 수 있다고 알렸다(명세 10 §12). */
  screen?: boolean;
}

/** `offline.sent`: 요청을 PC 에 보낸 뒤 답을 못 받고 끊겼다. */
export type PcReply = PcResult | { status: 'offline'; sent?: boolean } | { status: 'timeout' };
