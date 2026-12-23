import { describe, expect, it } from 'vitest';
import { quotableText, saidText, TRANSCRIPT_MARK } from '../src/explore.js';

describe('통화에서 받아 적은 말', () => {
  const voice = { callId: 'c1' };

  it('`quote` 검사에서는 빈 글이고, 그 밖에 실을 때는 표시가 붙는다', () => {
    expect(quotableText({ text: '응', voice })).toBe('');
    expect(quotableText({ text: '응' })).toBe('응');
    expect(quotableText({ text: '응', fromCall: 'p1' })).toBe('');
    expect(saidText({ text: '응', voice })).toBe(`${TRANSCRIPT_MARK} 응`);
    expect(saidText({ text: '응' })).toBe('응');
    expect(saidText({ voice })).toBe('');
  });
});
