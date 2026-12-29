import type { Redis } from 'ioredis';
import { postMessage } from '@pickle/events';
import type { Db } from '@pickle/db';
import type { ChatJob } from '@pickle/queues';
import { confirmText } from '../base/texts.js';

export interface ChatDeps {
  db: Db;
  redis: Redis;
  /** 대화 차례. 모델·시스템 프롬프트는 이 뒤에서 붙는다. */
  runTurn?: (deps: ChatDeps, userId: string, messageId: string) => Promise<void>;
}

/** chat 큐 작업 하나를 처리한다. 사용자별 직렬화는 바깥(`UserLock`)이 맡는다. */
export async function handleChatJob(deps: ChatDeps, job: ChatJob): Promise<void> {
  if (job.kind === 'choice-confirm') {
    const text = confirmText(job.choiceId);
    if (!text) return;
    // 고정 clientId 라 작업이 겹쳐도 말풍선은 하나.
    await postMessage(deps.db, deps.redis, { userId: job.userId, role: 'pickle', kind: 'text', body: { text }, clientId: `confirm:${job.messageId}` });
    return;
  }
  await deps.runTurn?.(deps, job.userId, job.messageId);
}
