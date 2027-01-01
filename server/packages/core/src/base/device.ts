import type { DeviceDeps } from '@pickle/events';
import type { FeatureDeps } from './feature.js';

/** 기기에 일을 시킬 때 쓰는 것. */
export const deviceDeps = (deps: FeatureDeps): DeviceDeps => ({ db: deps.db, redis: deps.redis, now: () => deps.now().getTime(), waitMs: deps.connect.deviceWaitMs });
