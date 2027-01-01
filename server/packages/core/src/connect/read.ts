import type { ConnectedKind } from '@pickle/agent';

export interface ConnectedRead {
  kind: ConnectedKind;
  query?: string;
  from?: string;
  to?: string;
  /** `availability`: 되는지 볼 시각. */
  at?: string;
  /** `availability`: 차 있는 시간을 늘어놓지 않고 [at] 이 되는지만 답한다. */
  only?: 'at';
}
