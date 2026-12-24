import { defineConfig } from 'vitest/config';

// e2e 는 파일 하나가 Chrome 하나를 띄워 함께 쓴다.
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], fileParallelism: false, testTimeout: 5000, hookTimeout: 30000 } });
