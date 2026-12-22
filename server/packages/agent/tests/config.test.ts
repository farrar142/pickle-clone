import { describe, expect, it } from 'vitest';
import { checkLlmBaseUrl } from '../src/config.js';

const stub = 'http://dev-llm:8092/v1';

describe('모델 주소 검사', () => {
  it('운영 꼴에서는 가짜 모델 서버 주소를 거절한다', () => {
    for (const url of [stub, 'dev-llm:8092']) {
      expect(checkLlmBaseUrl({ NODE_ENV: 'production', ANTHROPIC_BASE_URL: url })).toEqual({ ok: false, reason: expect.stringContaining('DEV_LLM_ALLOW=1') });
    }
  });

  it('DEV_LLM_ALLOW=1 이면 쓰고, 가짜를 쓴다고 한 줄 남긴다', () => {
    expect(checkLlmBaseUrl({ NODE_ENV: 'production', DEV_LLM_ALLOW: '1', ANTHROPIC_BASE_URL: stub })).toEqual({ ok: true, line: `가짜 모델 서버를 쓴다: ${stub}` });
  });

  it('주소가 없거나 https 면 그대로 뜨고, 로그에 자격·쿼리를 남기지 않는다', () => {
    expect(checkLlmBaseUrl({ NODE_ENV: 'production' })).toEqual({ ok: true, line: null });
    expect(checkLlmBaseUrl({ NODE_ENV: 'production', ANTHROPIC_BASE_URL: 'https://user:fake-secret@proxy.test/v1?k=fake' })).toEqual({ ok: true, line: '모델 주소: https://proxy.test/v1' });
    expect(checkLlmBaseUrl({ ANTHROPIC_BASE_URL: stub }).ok).toBe(true);
  });
});
