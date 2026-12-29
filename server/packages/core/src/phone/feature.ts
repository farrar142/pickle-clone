// 통화의 도구·job 이 꽂히는 자리(명세 07). 06 의 `FEATURES` 와 따로 두고, `CALLS_ENABLED` 로만 올라간다.
import type { CallSettings } from '@pickle/protocol';
import type { PhoneJob, Queues } from '@pickle/queues';
import type { FeatureDeps, Features, WorkerFeature } from '../base/feature.js';

export interface CallFeatureOptions {
  settings: CallSettings;
  queues: Pick<Queues, 'phone' | 'voice'>;
  /** 작업 컴퓨터가 있다(번호 찾기). */
  computer?: boolean;
  /** `PHONEBOOK_KEY`. 있으면 번호 연락처의 사람에게 건다(명세 15 §6.3). */
  phonebookKey?: string;
}

export interface CallFeature extends WorkerFeature {
  /** `phone` 큐. */
  phoneJob?(deps: FeatureDeps, job: PhoneJob): Promise<void>;
}

export async function runPhoneJob(f: Features, job: PhoneJob): Promise<void> {
  const m = f.list.find((m): m is CallFeature => 'phoneJob' in m);
  if (m) return m.phoneJob!(f.deps, job);
  console.warn('[worker] 처리할 곳이 없는 전화 job');
}
