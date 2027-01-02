import { defineConfig } from 'vitest/config';

import '../../vitest.env.mjs';

export default defineConfig({
  test: {
    // 마이그레이션을 끝낸 템플릿 DB 를 한 번 만들고 시험 파일마다 복제한다(@pickle/db/testing).
    // 큰 첨부 왕복(deploy/vault-node/test.sh)은 DB 를 쓰지 않는다.
    globalSetup: process.env.VAULT_PROVIDERS_URL ? [] : ['@pickle/db/testing'],
    setupFiles: ['./tests/usageSetup.ts'],
    include: ['tests/**/*.test.ts'],
    testTimeout: 5000,
    hookTimeout: 20000,
    fileParallelism: false,
    // 한 작업자가 파일을 차례로 돌며 모듈을 다시 불러오지 않는다(import 가 시험 시간의 절반이었다).
    isolate: false,
  },
});
