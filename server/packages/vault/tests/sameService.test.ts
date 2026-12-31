import { describe, expect, it } from 'vitest';
import { SAME_SERVICE_GROUPS, sameServiceSites, siteCover } from '../src/sameService.js';

describe('「같은 서비스」 묶음 표', () => {
  it('한 사이트는 한 묶음에만 있고, 서로의 하위 주소가 아니다', () => {
    const all = SAME_SERVICE_GROUPS.flat();
    expect(new Set(all).size).toBe(all.length);
    for (const a of all) expect(all.filter((b) => b !== a && a.endsWith(`.${b}`))).toEqual([]);
  });

  it('하위 주소에 저장한 로그인도 같은 묶음을 쓴다', () => {
    expect(siteCover('signin.ebay.com', 'www.ebay.co.uk')).toBe('peer');
    expect(siteCover('signin.ebay.com', 'signin.ebay.com')).toBe('own');
    expect(siteCover('signin.ebay.com', 'ebay.com')).toBeNull();
  });

  it('표에 없는 사이트는 그 사이트와 하위 주소뿐이다', () => {
    expect(sameServiceSites('shop.example')).toEqual([]);
    expect(siteCover('shop.example', 'm.shop.example')).toBe('own');
    expect(siteCover('amazon.com', 'amazon-shop.com')).toBeNull();
    expect(siteCover('amazon.com', 'evilamazon.de')).toBeNull();
  });
});
