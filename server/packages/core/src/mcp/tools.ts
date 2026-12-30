import type { WorkerFeature } from '../base/feature.js';

/** 연결한 MCP 서버의 도구(명세 18 §9). 도구가 없으면 모델에 보이지 않는다. */
export const mcpFeature: WorkerFeature = {
  name: 'mcp',
  chatTools: async () => null,
  taskTools: async () => null,
};
