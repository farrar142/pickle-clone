import type { WorkerFeature } from '../feature.js';

// 답장 확인(schedule.check_reply)(#484).
export const checkReplyFeature: WorkerFeature = { name: 'schedule-check-reply' };
