import { defineConfig } from 'vitest/config';

// 로컬에서는 저장소 뿌리의 .env 에서 TEST_DATABASE_URL 을 읽는다(이미 있는 환경 변수가 우선).
try {
  process.loadEnvFile(new URL('../../../.env', import.meta.url));
} catch {
  // .env 가 없으면 환경 변수만 쓴다.
}

export default defineConfig({
  test: {
    // 마이그레이션을 끝낸 템플릿 DB 를 한 번 만들고 시험 파일마다 복제한다(@pickle/db/testing).
    globalSetup: ['@pickle/db/testing'],
    include: ['tests/**/*.test.ts'],
    testTimeout: 5000,
    hookTimeout: 20000,
    fileParallelism: false,
  },
});
