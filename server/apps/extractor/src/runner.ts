import { Worker } from 'node:worker_threads';
import type { OpRequest, OpResult } from './ops.js';
import type { ExtractCode } from './error.js';

export type Outcome = { ok: OpResult } | { code: ExtractCode } | { failed: 'timeout' | 'crashed' };

/** 문서 XML 을 푼 글이 스레드의 힙을 넘으면 그 요청만 죽는다. */
const HEAP_MB = 700;

export const threadRunner =
  (timeoutMs: number) =>
  (request: OpRequest): Promise<Outcome> =>
    new Promise((resolve) => {
      const worker = new Worker(new URL('./opWorker.js', import.meta.url), { workerData: request, resourceLimits: { maxOldGenerationSizeMb: HEAP_MB } });
      const done = (outcome: Outcome) => {
        clearTimeout(timer);
        void worker.terminate();
        resolve(outcome);
      };
      const timer = setTimeout(() => done({ failed: 'timeout' }), timeoutMs);
      worker.once('message', (m: { ok?: OpResult; code?: ExtractCode }) => done(m.ok ? { ok: m.ok } : m.code ? { code: m.code } : { failed: 'crashed' }));
      worker.once('error', () => done({ failed: 'crashed' }));
    });
