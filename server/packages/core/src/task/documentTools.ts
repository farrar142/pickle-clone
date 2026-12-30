import type { WorkerFeature } from '../base/feature.js';

/** 문서 도구(`make_document`·`append_document`·`read_document`, 명세 18 §3). 도구가 없으면 모델에 보이지 않는다. */
export const documentFeature: WorkerFeature = {
  name: 'documents',
  chatTools: async () => null,
  taskTools: async () => null,
};
