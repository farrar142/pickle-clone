import { defineConfig } from 'vitest/config';

// 로컬에서는 저장소 뿌리의 .env 에서 TEST_DATABASE_URL 을 읽는다(이미 있는 환경 변수가 우선).
try {
  process.loadEnvFile(new URL('../../../.env', import.meta.url));
} catch {
  // .env 가 없으면 환경 변수만 쓴다.
}

export default defineConfig({
  test: { globalSetup: ['tests/global-setup.ts'], include: ['tests/**/*.test.ts'], testTimeout: 20000, hookTimeout: 30000, fileParallelism: false },
});
