// 요청 하나를 제 스레드에서 연다. 시간이 넘으면 부모가 스레드째 끝낸다.
import { parentPort, workerData } from 'node:worker_threads';
import { ExtractFailure } from './error.js';
import { runOp, type OpRequest } from './ops.js';

try {
  parentPort!.postMessage({ ok: await runOp(workerData as OpRequest) });
} catch (e) {
  parentPort!.postMessage(e instanceof ExtractFailure ? { code: e.code } : { crashed: e instanceof Error ? e.name : typeof e });
}
