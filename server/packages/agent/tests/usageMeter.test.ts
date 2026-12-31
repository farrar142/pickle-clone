import { generateText, streamText } from 'ai';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createModelRouter, loadLlmConfig, onUnmeteredCall, withModelPurpose, withoutUsage, withUsageCharge } from '../src/index.js';
import { sseText } from './sse.js';

const unmetered: Array<string | null> = [];
let before: (purpose: string | null) => void;
beforeAll(() => {
  before = onUnmeteredCall((p) => unmetered.push(p));
});
afterAll(() => {
  onUnmeteredCall(before);
});

const router = createModelRouter(loadLlmConfig({ ANTHROPIC_API_KEY: 'k', MODEL_MAIN: 'claude-sonnet-x', MODEL_LIGHT: 'claude-haiku-x' }), { fetch: (async () => sseText('네')) as typeof globalThis.fetch, log: () => {} });
const call = () => generateText({ model: router.model('main'), prompt: '안녕' });

describe('모델 호출의 사용량', () => {
  // 시험 서버의 응답은 입력 1, 출력 1 토큰이다: (1 + 5) × 가중치.
  it('문맥의 주인에게 가중치를 곱한 에너지를 더하고, 흘려받는 호출도 더한다', async () => {
    const got: number[] = [];
    await withUsageCharge(async (n) => void got.push(n), async () => {
      await call();
      await streamText({ model: router.model('light'), prompt: '안녕' }).text;
    });
    expect(got).toEqual([18, 6]);
    expect(unmetered).toEqual([]);
  });

  it('안 쓰는 쓰임은 더하지 않고, 문맥 없는 호출은 알린다', async () => {
    const got: number[] = [];
    await withUsageCharge(async (n) => void got.push(n), () => withoutUsage('briefing', call));
    expect(got).toEqual([]);
    expect(unmetered).toEqual([]);
    await withModelPurpose('새 쓰임', call);
    expect(unmetered).toEqual(['새 쓰임']);
  });

  it('셈이 실패해도 호출은 그대로다', async () => {
    const r = await withUsageCharge(async () => {
      throw new Error('db');
    }, call);
    expect(r.text).toBe('네');
  });
});
