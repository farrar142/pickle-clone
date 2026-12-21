import { describe, expect, it } from 'vitest';
import { bundleEtag, SERVER_BUNDLES, TASK_CARD_BUNDLE, TASK_CARD_REF, validateBundle } from '../src/index.js';
import { fixture } from './fixtures.js';

describe('서버 번들 원본', () => {
  it('task-card@1 은 검증을 통과하고 앱 해석기 시험의 원본과 같다', () => {
    expect(validateBundle(TASK_CARD_BUNDLE).ok).toBe(true);
    expect(TASK_CARD_BUNDLE).toEqual(fixture('bundles/task-card.bundle.json'));
    expect(SERVER_BUNDLES[TASK_CARD_REF]).toBe(TASK_CARD_BUNDLE);
  });

  it('ETag 는 본문이 같으면 같고 달라지면 바뀐다', () => {
    const a = bundleEtag(TASK_CARD_BUNDLE);
    expect(a).toMatch(/^"[0-9a-f]{32}"$/);
    expect(bundleEtag({ ...TASK_CARD_BUNDLE })).toBe(a);
    expect(bundleEtag({ ...TASK_CARD_BUNDLE, version: 2 })).not.toBe(a);
  });
});
