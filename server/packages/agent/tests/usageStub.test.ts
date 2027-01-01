import { createModelRouter, loadLlmConfig, withUsageCharge } from '../src/index.js';
import { generateText } from 'ai';
import { describe, expect, it } from 'vitest';
import { DEV_LLM_API_KEY, startDevLlm } from '../../../apps/api/src/dev/devLlm.js';

describe('가짜 모델 서버 — 사용량', () => {
  // 작은 수(입력 1, 출력 1)를 내고 진짜 모델과 같은 식으로 센다: (1 + 5×1) × 가중치.
  it('스텁의 호출도 에너지로 깎인다', async () => {
    const stub = await startDevLlm({ port: 0, shopUrl: 'http://shop.test', otherShopUrl: 'http://other.test' });
    try {
      const router = createModelRouter(loadLlmConfig({ ANTHROPIC_API_KEY: DEV_LLM_API_KEY, ANTHROPIC_BASE_URL: stub.url, MODEL_MAIN: 'claude-sonnet-x', MODEL_LIGHT: 'claude-haiku-x' }), { log: () => {} });
      const got: number[] = [];
      await withUsageCharge(async (n) => void got.push(n), async () => {
        await generateText({ model: router.model('main'), prompt: '안녕' });
        await generateText({ model: router.model('light'), prompt: '안녕' });
      });
      expect(got).toEqual([18, 6]);
    } finally {
      await stub.close();
    }
  });
});
