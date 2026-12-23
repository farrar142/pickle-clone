import type { WorkerFeature } from '../feature.js';

// 첫 읽기·따라 읽기(sync 큐)와 확인한 기억(#475).
export const syncFeature: WorkerFeature = { name: 'connect-sync' };
