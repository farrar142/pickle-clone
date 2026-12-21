import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, type Harness } from './helpers.js';

describe('GET /healthz', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  it('200 과 status ok 를 준다', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });
  });

  it('deep=1 은 모델 설정 검사 결과(빠진 키 이름)를 함께 준다', async () => {
    const saved = { ...process.env };
    for (const k of Object.keys(process.env)) if (k.startsWith('AI_') || k === 'ANTHROPIC_API_KEY') delete process.env[k];
    process.env.AI_IDENTITY_CLIENT_ID = 'cid';
    try {
      const res = await h.app.inject({ method: 'GET', url: '/healthz?deep=1' });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { status: string; llm: { ok: boolean; missing: string[] } };
      expect(body.status).toBe('ok');
      expect(body.llm.ok).toBe(false);
      expect(body.llm.missing).toContain('AI_IDENTITY_CLIENT_SECRET');
      expect(JSON.stringify(body)).not.toContain('"cid"');
    } finally {
      process.env = saved;
    }
  });
});
