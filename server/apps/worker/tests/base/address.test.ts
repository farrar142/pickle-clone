import { describe, expect, it } from 'vitest';
import { openedAddresses, recordAddress } from '@pickle/core/base/address.js';
import { doneLineText, permissionRecordText, taskRecordText } from '@pickle/core/base/texts.js';

describe('기록에 싣는 주소(#212)', () => {
  it('포트·경로·평범한 쿼리는 두고 사용자 정보·비밀값·토큰 조각은 뺀다', () => {
    expect(recordAddress('http://me:pw@shop.test:8080/goods?keyword=cup&page=2&access_token=abc&apiKey=1#id_token=zz')).toBe('http://shop.test:8080/goods?keyword=cup&page=2');
    expect(recordAddress('https://shop.test/a?ref=a1b2c3d4e5f6a7b8c9d0e1f2a3#/cart')).toBe('https://shop.test/a#/cart');
    expect(recordAddress('chrome-error://chromewebdata/')).toBeNull();
  });

  it('열지 못한 주소와 검색 주소는 빼고, 같은 사이트는 몇 개만 남긴다', () => {
    const ok = (url: string) => ({ url, label: 'shop.test 페이지를 읽었어요' });
    expect(
      openedAddresses([
        { url: 'http://shop.test/shop', label: 'shop.test 페이지를 열지 못했어요' },
        { url: 'https://search.naver.com/search.naver?query=x', label: '“x” 검색을 했어요' },
        ...[1, 2, 3, 4].map((n) => ok(`http://shop.test:8080/${n}`)),
      ]),
    ).toEqual(['http://shop.test:8080/1', 'http://shop.test:8080/2', 'http://shop.test:8080/3']);
  });
});

describe('기록의 시각(#212)', () => {
  const at = new Date('2026-12-22T05:00:00Z');
  const answeredAt = new Date('2026-12-22T05:03:00Z');
  const finishedAt = new Date('2026-12-22T05:04:00Z');

  it('한 일 줄에 부탁·답·끝난 시각이 함께 있다', () => {
    const line = doneLineText({ at, finishedAt, task: '컵 주문', status: 'succeeded', declined: false, permissions: [{ title: '주문할까요?', status: 'answered', answer: '주문하기', answeredBy: 'button', answeredAt }] });
    expect(line).toBe('12/22 14:00에 부탁 「컵 주문」 완료 · 허락 「주문할까요?」 버튼 답: 「주문하기」 (12/22 14:03에 답함) · 12/22 14:04에 끝남');
  });

  it('이력의 [기록] 줄에도 끝난 시각·답한 시각이 있다', () => {
    expect(taskRecordText({ title: '컵 주문', status: 'succeeded', steps: [], finishedAt: finishedAt.toISOString() })).toBe('[기록] 작업 「컵 주문」 — 완료 (12/22 14:04에 끝남)');
    expect(permissionRecordText({ title: '주문할까요?', status: 'answered', answerText: '주문하기', answeredBy: 'button' }, undefined, answeredAt)).toContain('(12/22 14:03에 답함)');
  });
});
