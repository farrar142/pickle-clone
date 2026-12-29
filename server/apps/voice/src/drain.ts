import { CALL_LIMITS } from '@pickle/protocol';

/** 종료 신호를 받고 하던 통화를 기다리는 상한: 실제 전화 한 통(울림 + 통화). `stop_grace_period` 와 deploy.sh 의 내림 시간은 이보다 길다. */
export const DRAIN_MS = CALL_LIMITS.phoneRingMs + CALL_LIMITS.phoneMaxMs;

/** 새 일을 받지 않고 하던 통화가 끝나기를 기다린다. 상한을 넘기면 `stopping` 으로 알려 통화가 안내하고 닫게 한다(#1195). */
export async function drain(worker: { close(): Promise<void> }, stopping: AbortController): Promise<void> {
  const limit = setTimeout(() => stopping.abort(), DRAIN_MS);
  try {
    await worker.close();
  } finally {
    clearTimeout(limit);
  }
}
