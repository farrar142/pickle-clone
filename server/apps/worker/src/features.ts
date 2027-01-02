import { calendarWatchFeature } from './automation/calendar.js';
import { mailWatchFeature } from './automation/mail.js';
import { proactiveFeature } from './proactive/feature.js';
import { proactiveOffFeature } from './proactive/offTools.js';
import { automationNoticeFeature } from '@pickle/core/automation/notices.js';
import { addEventFeature } from './connect/addEvent.js';
import { changeMailFeature } from './connect/changeMail.js';
import { sendMailFeature } from './connect/sendMail.js';
import { mailFileFeature } from './connect/mailFile.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import { lookUpFeature } from './chat/lookUp.js';
import { syncFeature } from './connect/sync.js';
import { exploreFeature } from './chat/explore.js';
import { diaryFeature } from './chat/diary.js';
import type { WorkerFeature } from '@pickle/core/base/feature.js';
import { briefingFeature } from './schedule/briefing.js';
import { checkReplyFeature } from './schedule/checkReply.js';
import { scheduleEngineFeature } from './schedule/engine.js';
import { scheduleToolsFeature } from '@pickle/core/schedule/tools.js';
import { webWatchFeature } from './watch/feature.js';
import { documentFeature } from '@pickle/core/task/documentTools.js';
import { profileFeature } from '@pickle/core/profile/feature.js';
import { imageFeature } from '@pickle/core/media/imageTools.js';
import { rewindFeature } from '@pickle/core/chat/rewindTools.js';
import { mcpFeature } from '@pickle/core/mcp/tools.js';
import { financeFeature } from '@pickle/core/connect/finance/feature.js';
import { driveFeature } from '@pickle/core/connect/driveTools.js';
import { phoneToolsFeature } from './chat/phoneTools.js';
import { partnerFeature } from '@pickle/core/partners/feature.js';
import { travelFeature } from '@pickle/core/travel/feature.js';

/** 여섯째 조각의 기능. 서버 설정(`CONNECTIONS_ENABLED`)이 꺼져 있으면 worker 에 하나도 올리지 않는다. */
export const FEATURES: readonly WorkerFeature[] = [
  linkFeature,
  lookUpFeature,
  addEventFeature,
  changeMailFeature, sendMailFeature, mailFileFeature,
  syncFeature,
  scheduleEngineFeature,
  scheduleToolsFeature,
  briefingFeature,
  checkReplyFeature,
  automationNoticeFeature,
  exploreFeature,
  mailWatchFeature,
  proactiveFeature,
  proactiveOffFeature,
  calendarWatchFeature,
  webWatchFeature(process.env),
];

/** 명세 18 의 도구. 연결 설정과 상관없이 늘 올리고, 도구마다 자기 조건이 안 맞으면 null 을 낸다. */
export const TOOL_FEATURES: readonly WorkerFeature[] = [documentFeature, imageFeature, rewindFeature, mcpFeature, diaryFeature, profileFeature, phoneToolsFeature, partnerFeature, financeFeature, driveFeature, travelFeature];
