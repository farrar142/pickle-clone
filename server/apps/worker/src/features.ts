import { calendarWatchFeature } from './automation/calendar.js';
import { mailWatchFeature } from './automation/mail.js';
import { automationNoticeFeature } from './automation/notices.js';
import { addEventFeature } from './connect/addEvent.js';
import { linkFeature } from './automation/link.js';
import { lookUpFeature } from './connect/lookUp.js';
import { syncFeature } from './connect/sync.js';
import { exploreFeature } from './chat/explore.js';
import type { WorkerFeature } from './base/feature.js';
import { briefingFeature } from './schedule/briefing.js';
import { checkReplyFeature } from './schedule/checkReply.js';
import { scheduleEngineFeature } from './schedule/engine.js';
import { scheduleToolsFeature } from './schedule/tools.js';
import { webWatchFeature } from './watch/feature.js';

/** 여섯째 조각의 기능. 서버 설정(`CONNECTIONS_ENABLED`)이 꺼져 있으면 worker 에 하나도 올리지 않는다. */
export const FEATURES: readonly WorkerFeature[] = [
  linkFeature,
  lookUpFeature,
  addEventFeature,
  syncFeature,
  scheduleEngineFeature,
  scheduleToolsFeature,
  briefingFeature,
  checkReplyFeature,
  automationNoticeFeature,
  exploreFeature,
  mailWatchFeature,
  calendarWatchFeature,
  webWatchFeature(process.env),
];
