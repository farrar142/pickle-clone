import { defineConfig } from 'vitest/config';

import '../../vitest.env.mjs';

export default defineConfig({
  test: { globalSetup: ['src/testing.ts'], include: ['tests/**/*.test.ts'], testTimeout: 20000, hookTimeout: 30000, fileParallelism: false },
});
