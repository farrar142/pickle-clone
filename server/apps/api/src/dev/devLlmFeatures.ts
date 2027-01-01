/**
 * 여섯째 조각의 가짜 모델 규칙. 기능마다 파일 하나를 채운다. 알아듣는 말이 아니면 null — 기존 규칙이 답한다.
 */
import { automationRules } from './devLlmAutomation.js';
import { addEventRules } from './devLlmAddEvent.js';
import { briefingRules } from './devLlmBriefing.js';
import { documentRules } from './devLlmDocuments.js';
import { exploreRules } from './devLlmExplore.js';
import { imageRules } from './devLlmImages.js';
import { diaryRules } from './devLlmDiary.js';
import { lookUpRules } from './devLlmLookUp.js';
import { mcpRules } from './devLlmMcp.js';
import { pcRules } from './devLlmPc.js';
import { phoneRules } from './devLlmPhone.js';
import { proactiveRules } from './devLlmProactive.js';
import type { Block, LlmRequest } from './devLlmRules.js';
import { scheduleRules } from './devLlmSchedule.js';
import { attachmentRules } from './devLlmAttachments.js';
import { syncRules } from './devLlmSync.js';

/** `said` 는 마지막 사용자 말(도구 결과를 돌려받는 차례면 빈 글), `system` 은 시스템 프롬프트, `tools` 는 받은 도구 이름. */
export type FeatureRule = (r: LlmRequest, said: string, system: string, tools: ReadonlySet<string>) => Block[] | null;

const RULES: readonly FeatureRule[] = [imageRules, attachmentRules, mcpRules, proactiveRules, automationRules, pcRules, phoneRules, lookUpRules, addEventRules, documentRules, syncRules, briefingRules, scheduleRules, exploreRules, diaryRules];

export function featureReply(...args: Parameters<FeatureRule>): Block[] | null {
  for (const rule of RULES) {
    const out = rule(...args);
    if (out) return out;
  }
  return null;
}
