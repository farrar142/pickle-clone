// 자동화의 worker 모듈. 메일·일정·웹의 확인(`watchers`)은 각 덩어리의 모듈이 낸다.
import type { WorkerFeature } from '@pickle/core/base/feature.js';
import type { Watcher } from '@pickle/core/base/automationContract.js';
import { runAutomationJob, sweepAutomations } from '@pickle/core/automation/engine.js';
import { automationChatTools } from '@pickle/core/automation/tools.js';

export function automationFeature(o: { enabled: boolean; watchers: readonly Watcher[] }): WorkerFeature {
  const kinds = ['cycle' as const, ...new Set(o.watchers.map((w) => w.trigger))];
  return {
    name: 'automation',
    sweep: (deps) => sweepAutomations(deps, o),
    // 끈 배포에서도 연결 확인은 돈다: 먼저 말하기가 같은 확인을 쓴다(명세 22 §4).
    automationsOff: !o.enabled,
    automationJob: async (deps, job) => {
      if (o.enabled || job.kind === 'connection') await runAutomationJob(deps, o.watchers, job, o.enabled);
    },
    ...(o.enabled ? { chatTools: (deps, ctx) => automationChatTools(deps, ctx, kinds) } : {}),
  };
}
