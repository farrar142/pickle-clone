import { describe, expect, it } from 'vitest';
import { bundleEtag, findBundle, PERMISSION_CARD_BUNDLE, PERMISSION_CARD_REF, PERMISSION_CARD_V2_BUNDLE, SERVER_BUNDLES, TASK_CARD_BUNDLE, TASK_CARD_REF, TASK_CARD_V2_BUNDLE, validateBundle } from '../src/index.js';
import { fixture } from './fixtures.js';

describe('서버 번들 원본', () => {
  it.each([
    ['task-card@1', TASK_CARD_BUNDLE, 'task-card.bundle.json'],
    ['task-card@2', TASK_CARD_V2_BUNDLE, 'task-card-2.bundle.json'],
    ['permission-card@1', PERMISSION_CARD_BUNDLE, 'permission-card.bundle.json'],
    ['permission-card@2', PERMISSION_CARD_V2_BUNDLE, 'permission-card-2.bundle.json'],
  ])('%s 는 검증을 통과하고 앱 해석기 시험의 원본과 같다', (ref, bundle, file) => {
    expect(validateBundle(bundle)).toMatchObject({ ok: true });
    expect(bundle).toEqual(fixture(`bundles/${file}`));
    expect(SERVER_BUNDLES[ref]).toBe(bundle);
  });

  it('새 카드가 가리키는 판과, 버전 없는 이름이 주는 판', () => {
    expect(TASK_CARD_REF).toBe('task-card@2');
    expect(PERMISSION_CARD_REF).toBe('permission-card@2');
    expect(findBundle('permission-card')).toBe(PERMISSION_CARD_V2_BUNDLE);
    expect(findBundle('task-card')).toBe(TASK_CARD_V2_BUNDLE);
    expect(findBundle('task-card@1')).toBe(TASK_CARD_BUNDLE);
    expect(findBundle('nope')).toBeUndefined();
    expect(findBundle('toString')).toBeUndefined();
  });

  it('ETag 는 본문이 같으면 같고 달라지면 바뀐다', () => {
    const a = bundleEtag(TASK_CARD_BUNDLE);
    expect(a).toMatch(/^"[0-9a-f]{32}"$/);
    expect(bundleEtag({ ...TASK_CARD_BUNDLE })).toBe(a);
    expect(bundleEtag({ ...TASK_CARD_BUNDLE, version: 2 })).not.toBe(a);
  });
});
