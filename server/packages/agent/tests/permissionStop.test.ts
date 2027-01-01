import { describe, expect, it } from 'vitest';
import { parsePermissionInput } from '../src/permission.js';

const declined = (...options: Array<string | { label: string; declines: boolean }>) => {
  const r = parsePermissionInput({ emoji: '🛒', title: '주문할까요?', rows: [{ label: '합계', value: '12,000원' }], options: options.map((o) => (typeof o === 'string' ? { label: o } : o)) });
  if (!r.ok) throw new Error(r.error);
  return r.value.options.filter((o) => o.declines).map((o) => o.label);
};

describe('하지 않는 쪽 표시가 없는 카드', () => {
  it('이름만으로 분명한 그만두기는 하지 않는 쪽이다', () => {
    for (const stop of ['그만두기', '하지 않기', '안 할래요', 'Not now', 'Never mind', 'やめておく', '先不要', 'Vazgeç', '아니요', '아니오', 'No', 'いいえ', '不要', 'Hayır', 'HAYIR']) expect(declined('주문하기', stop)).toEqual([stop]);
  });

  it('뜻이 갈리는 이름과 표시가 있는 카드는 그대로 둔다', () => {
    expect(declined('취소하기', '그대로 두기')).toEqual([]);
    expect(declined('Cancel', 'Keep')).toEqual([]);
    expect(declined('그만두기', { label: '남아 있기', declines: true })).toEqual(['남아 있기']);
  });
});
