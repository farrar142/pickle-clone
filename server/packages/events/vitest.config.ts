import { defineConfig } from 'vitest/config';

import '../../vitest.env.mjs';

export default defineConfig({
  test: { globalSetup: ['@pickle/db/testing'], include: ['tests/**/*.test.ts'], testTimeout: 5000, hookTimeout: 30000, fileParallelism: false },
});
