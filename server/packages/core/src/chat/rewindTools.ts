import type { WorkerFeature } from '../base/feature.js';

/** 대화 되돌리기 도구(`rewind_conversation`, 명세 18 §5). 도구가 없으면 모델에 보이지 않는다. */
export const rewindFeature: WorkerFeature = {
  name: 'rewind',
  chatTools: async () => null,
};
