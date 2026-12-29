// 자동화의 worker 모듈. 메일·일정·웹의 확인(`watchers`)은 각 덩어리의 모듈이 낸다.
import type { WorkerFeature } from '../base/feature.js';
import type { Watcher } from '../base/automationContract.js';
import { runAutomationJob, sweepAutomations } from './engine.js';
import { automationChatTools } from './tools.js';

export function automationFeature(o: { enabled: boolean; watchers: readonly Watcher[] }): WorkerFeature {
  const kinds = ['cycle' as const, ...new Set(o.watchers.map((w) => w.trigger))];
  return {
    name: 'automation',
    sweep: (deps) => sweepAutomations(deps, o),
    ...(o.enabled
      ? {
          automationJob: (deps, job) => runAutomationJob(deps, o.watchers, job),
          chatTools: (deps, ctx) => automationChatTools(deps, ctx, kinds),
        }
      : {}),
  };
}
