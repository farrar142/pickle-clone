import { defineConfig } from 'vitest/config';

try { process.loadEnvFile(new URL('../../../.env', import.meta.url)); } catch { /* .env 없으면 환경 변수만 */ }
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], testTimeout: 5000, hookTimeout: 30000 } });
