import type { WorkerFeature } from '../base/feature.js';

/** 그림 도구(`make_image`, 명세 18 §4). 도구가 없으면 모델에 보이지 않는다. */
export const imageFeature: WorkerFeature = {
  name: 'image',
  chatTools: async () => null,
  taskTools: async () => null,
};
