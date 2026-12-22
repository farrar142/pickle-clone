import { defineConfig } from 'vitest/config';

// 파일 셋이 저마다 Chromium 을 띄운다. 러너에서 한꺼번에 띄우면 beforeAll 한도를 넘겼다(#322).
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], fileParallelism: false, testTimeout: 5000, hookTimeout: 30000 } });
