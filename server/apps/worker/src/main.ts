import { createDb, databaseUrlFromEnv } from '@pickle/db';
import { createModelRouter, loadLlmConfig } from '@pickle/agent';
import { createRedis } from '@pickle/events';
import { createQueues } from '@pickle/queues';
import { unavailableComputer } from './computer.js';
import { loadWorkerConfig } from './config.js';
import { recoverSetups } from './setup.js';
import { createTurnRunner } from './turn.js';
import { startWorkers } from './workers.js';

const config = loadWorkerConfig();
const handle = createDb(databaseUrlFromEnv());
const redis = createRedis(config.redisUrl);
const queues = createQueues(redis);
const llm = loadLlmConfig();
if (llm.auth.kind === 'none') console.warn(`[worker] 모델 자격이 없다(${llm.auth.reason}) — 대화에는 안내 말풍선만 나간다`);
const router = createModelRouter(llm);
const workers = startWorkers({ db: handle.db, redis, chatConcurrency: config.chatConcurrency, router, computer: unavailableComputer, runTurn: createTurnRunner(router, { computerQueue: queues.computerQueue }) });

// 세팅 단계에서 멈춘 사용자를 다시 줄 세운다(jobId 가 같아 이미 줄 서 있으면 겹치지 않는다).
const recovered = await recoverSetups(handle.db, queues.setupQueue.enqueue);
console.log(`[worker] 시작 — 세팅 재개 ${recovered}명`);

let stopping = false;
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    if (stopping) return;
    stopping = true;
    // 새 작업을 받지 않고, 돌던 작업이 끝나면 닫는다.
    void workers
      .close()
      .then(() => queues.close())
      .then(() => redis.quit())
      .then(() => handle.close())
      .then(() => process.exit(0));
  });
}
