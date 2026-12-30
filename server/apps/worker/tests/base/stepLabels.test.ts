import { describe, expect, it } from 'vitest';
import { COMPUTER_TOOLS, stepLabel } from '@pickle/computer';
import { localize } from '@pickle/protocol';
import { PC_LABELS } from '../../src/pc/pc.js';

const INPUTS = [{}, { url: 'https://search.naver.com/search.naver?query=desk+lamp', path: '/workspace/a.md' }, { url: 'https://example.com/a', path: '/workspace/a.md', append: true }, { submit: true }];

describe('작업 카드의 진행 글', () => {
  it('영어·일본어에는 한국어가 남지 않는다', () => {
    const labels = new Set(Object.values(PC_LABELS).flat());
    for (const tool of [...COMPUTER_TOOLS, 'other'])
      for (const input of INPUTS) for (const failed of [false, true]) for (const pageUrl of [undefined, 'https://example.com/a', INPUTS[1]!.url]) labels.add(stepLabel(tool, input, { failed, pageUrl }));
    for (const locale of ['en', 'ja'] as const) expect([...labels].filter((l) => /[가-힣]/.test(localize(locale, l)))).toEqual([]);
  });
});
