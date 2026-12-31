/** 루프의 모듈이 함께 쓰는 한도·오류·멈춤 감시. */
import { PageStalledError } from '@pickle/computer';
import { LlmNotConfiguredError, ModelTimeoutError } from '@pickle/agent';
import { TAKEOVER_LOST_ERROR } from '@pickle/db';

export const DEFAULT_STALL_MS = 5 * 60_000;
export const DEFAULT_START_STALL_MS = 60_000;
export const DEFAULT_MAX_STEPS = 40;
/** 작업 하나의 모델 호출 상한. 단계로 세지 않는 도구만 부르는 차례도 센다. 화면 작업의 단계 상한(80)보다 넉넉하다. */
export const DEFAULT_MAX_MODEL_CALLS = 150;
/** 진전 없이 같은 호출이 이어지는 것을 이만큼까지만 둔다. */
export const REPEATED_TURNS_MAX = 5;
/** 로그인 상태 저장은 컴퓨터 자리를 쥔 채 하므로 작업 단계보다 훨씬 짧게 기다린다. */
export const DEFAULT_LOGIN_STATE_SAVE_MS = 5_000;
/** 새 말의 판정을 기다리는 상한. 표시 자체의 수명이 더 짧다. */
export const JUDGE_WAIT_MS = 60_000;

export class StalledError extends Error {
  constructor(
    message: string,
    /** 멈춘 자리(고정 이름). */
    readonly at: string,
  ) {
    super(message);
  }
}
/** 첫 단계를 적기 전에 새 컨테이너로 다시 해도 멈췄다. */
export class StartStalledError extends StalledError {}

/** `fn` 이 `ms` 안에 끝나지 않으면 신호를 보내 멈추고 `StalledError`. */
export async function withStall<T>(ms: number, at: string | (() => string), fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(new StalledError(`${ms}ms 동안 진행이 없다`, typeof at === 'string' ? at : at()));
    }, ms);
  });
  try {
    return await Promise.race([fn(ac.signal), stalled]);
  } finally {
    clearTimeout(timer);
  }
}

export const errorCodeOf = (e: unknown): string =>
  e instanceof StalledError || e instanceof PageStalledError ? 'stalled' : e instanceof ModelTimeoutError ? 'model_timeout' : e instanceof LlmNotConfiguredError ? 'model_unavailable' : e instanceof StorageError ? 'storage_failed' : e instanceof StepLimitError ? 'step_limit' : e instanceof TimeLimitError ? 'time_limit' : e instanceof UsageOverError ? 'usage_over' : e instanceof FileNotSavedError ? 'file_not_saved' : e instanceof NoResultError ? 'no_result' : e instanceof TakeoverLostError ? TAKEOVER_LOST_ERROR : e instanceof PcOfflineError ? 'pc_offline' : e instanceof EngineUnsupportedError ? 'engine_unsupported' : e instanceof EngineMismatchError ? 'engine_mismatch' : 'error';

/** 작업에 적힌 엔진을 이 worker 가 돌리지 못한다. */
export class EngineUnsupportedError extends Error {}
/** 저장한 상태를 이 코드가 이을 수 없다. */
export class EngineMismatchError extends Error {}
/** 시작하거나 이어 가기 전에 읽지 못했다. 작업 상태를 옮기지 않았으니 job 을 미뤄 다시 한다. */
export class ReadDeferred extends Error {}
export class StepLimitError extends Error {}
/** 예약한 작업이 대기를 뺀 시간 한도를 넘겼다. */
export class TimeLimitError extends Error {}
/** 하루 사용량이 150% 에 닿았다(명세 21 §3). */
export class UsageOverError extends Error {}
/** 직접 조작을 기다리던 화면을 잃었고 이어 갈 수 없다(SIGTERM·컨테이너 죽음). */
export class TakeoverLostError extends Error {}
/** 꺼진 PC 를 하루 동안 기다렸다. */
export class PcOfflineError extends Error {}
/** 사용자가 채팅으로 그만두라고 했다. */
export class StoppedError extends Error {}
/** 문서를 쓰려 했는데(`file_write`) 하나도 남기지 못하고 끝났다. 완료로 닫지 않는다(리뷰 F1). */
export class FileNotSavedError extends Error {}
/** 결과 파일이 없고 마지막 도구 단계가 실패로 끝났다 — 일을 이루지 못했는데 모델은 말로만 마무리했다(리뷰 F1′). */
export class NoResultError extends Error {}
export class StorageError extends Error {
  constructor(readonly cause: unknown) {
    super('결과 파일을 보관하지 못했다');
  }
}
/** 이 worker 의 컴퓨터 칸이 다 찼다. */
export class SeatFullError extends Error {
  /** `mine` 은 사용자의 컴퓨터를 다른 작업이 쓰는 것, `full` 은 칸이 다 찬 것. */
  constructor(readonly why: 'full' | 'mine') {
    super(why);
  }
}
export class ComputerOpenError extends Error {
  constructor(readonly cause: unknown) {
    super('컴퓨터를 열지 못했다');
  }
}

/**
 * 실패로 돌려준 도구 호출 한 줄. 모델에게 준 글은 남기지 않고 고정된 이름만 남긴다.
 * 도구 이름은 모델이 낸 글이라 이름 모양이 아니면 적지 않는다.
 */
export function logToolFailed(taskId: string, tool: string, reason: string): void {
  console.warn(JSON.stringify({ level: 'warn', event: 'tool_call_failed', taskId, tool: /^[a-z0-9_]{1,40}$/i.test(tool) ? tool : 'unknown', reason }));
}
