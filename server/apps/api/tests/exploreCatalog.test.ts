import { describe, expect, it } from 'vitest';
import { popularCategories, siteCategory, startersFor } from '../src/exploreCatalog.js';

describe('둘러보기 분류 표', () => {
  it('도메인과 그 아래 주소만 분류한다', () => {
    expect(siteCategory('https://www.coupang.com/np/search?q=x')).toBe('shopping');
    expect(siteCategory('booking.naver.com/x')).toBe('booking');
    expect(siteCategory('https://notcoupang.com')).toBeNull();
    expect(siteCategory('https://coupang.com.example.test')).toBeNull();
    expect(siteCategory('https://www.naver.com')).toBeNull();
    expect(siteCategory('http://[')).toBeNull();
  });

  it('서로 다른 사용자 5명부터 센다', () => {
    const opens = (n: number, url: string) => Array.from({ length: n }, (_, i) => ({ userId: `u${i}`, url }));
    expect(popularCategories([...opens(4, 'coupang.com'), ...Array(9).fill({ userId: 'u0', url: 'coupang.com' })])).toEqual([]);
    expect(popularCategories([...opens(5, 'coupang.com'), ...opens(5, 'weather.go.kr')])).toEqual(['shopping', 'weather']);
  });

  it('정해 둔 카드는 같은 날 같게, 겹치지 않게 고른다', () => {
    const picked = startersFor('u1', '2026-12-23');
    expect(startersFor('u1', '2026-12-23')).toEqual(picked);
    expect(new Set(picked.map((c) => c.key)).size).toBe(3);
  });
});
