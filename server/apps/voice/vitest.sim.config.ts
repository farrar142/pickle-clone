import { defineConfig } from 'vitest/config';
import base from './vitest.config.js';

// 실제 모델로 가짜 가게의 대본을 도는 것. 자동 검사에는 들지 않는다.
export default defineConfig({
  test: { ...base.test, include: ['tests/*.sim.ts'], testTimeout: 900_000, maxConcurrency: 3, disableConsoleIntercept: true },
});
