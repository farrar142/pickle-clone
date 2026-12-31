import { describe, expect, it } from 'vitest';
import { readerModel } from '../src/reader.js';

const router = (own?: string) => ({ providerFor: () => own, has: () => false }) as never;

describe('연결 전 안내가 말할 읽는 모델', () => {
  const all = ['anthropic', 'bridge', 'gemini', 'local'];
  it('기본 공급자는 연습용 모델이면 stub, 아니면 anthropic', () => {
    expect(readerModel(router(), 'u', all, { DEV_LLM_ALLOW: '1' })).toBe('stub');
    expect(readerModel(router(), 'u', all, {})).toBe('anthropic');
  });
  it('맡은 공급자를 그대로 말한다', () => {
    for (const own of ['bridge', 'gemini', 'local']) expect(readerModel(router(own), 'u', all, { DEV_LLM_ALLOW: '1' })).toBe(own);
  });
  it('읽을 모델이 없으면 말하지 않는다', () => {
    expect(readerModel(router('gemini'), 'u', ['local'], {})).toBeUndefined();
  });
});
