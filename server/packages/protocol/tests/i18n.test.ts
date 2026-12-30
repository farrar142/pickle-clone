import { describe, expect, it } from 'vitest';
import { findBundle } from '../src/bundles.js';
import { localeOf, localize, localizeBundle, localizeDeep, localizeOp } from '../src/i18n.js';

/** 서버가 만드는 글의 언어(명세 16 §10). */
describe('서버가 만드는 글의 언어', () => {
  it('Accept-Language 의 앞 언어를 고르고 모르면 한국어다', () => {
    expect([localeOf('en-US,en;q=0.9'), localeOf('ja'), localeOf('fr'), localeOf(undefined)]).toEqual(['en', 'ja', 'ko', 'ko']);
  });

  it('한국어 사용자에게는 글이 그대로다', () => {
    expect(localize('ko', '로그인이 필요해요.')).toBe('로그인이 필요해요.');
  });

  it('고정 글과 빈칸 있는 글을 옮긴다', () => {
    expect(localize('en', '로그인이 필요해요.')).toBe('You need to sign in.');
    expect(localize('ja', '로그인이 필요해요.')).toBe('ログインが必要です。');
    expect(localize('en', '새 메일 — 「Alice」 「invoice」')).toBe('New mail — “Alice” “invoice”');
  });

  it('짧은 틀은 사용자가 쓴 한국어에 맞지 않는다', () => {
    expect(localize('en', '오늘 할 일')).toBe('오늘 할 일');
    expect(localize('en', '3분')).toBe('3 min');
  });

  it('날짜 틀의 요일을 옮긴다', () => {
    expect(localize('en', '매주 월요일 09:00')).toBe('Every week (Mon) 09:00');
    expect(localize('ja', '12월 26일 (토)')).toBe('12月26日（土）');
    // 앱이 읽어 제 언어로 그리는 제안 시각은 그대로 둔다.
    expect(localize('en', '2026년 12월 26일 (토) 19:00')).toBe('2026년 12월 26일 (토) 19:00');
  });

  it('표에 없는 글은 그대로 두고, 여러 줄은 줄마다 옮긴다', () => {
    expect(localize('en', '내일 보자')).toBe('내일 보자');
    expect(localize('en', '통화 종료\n응답 없음')).toBe('Call ended\nNo answer');
  });

  it('보이는 자리의 글만 옮기고 사용자가 확인하는 값은 그대로다', () => {
    expect(localizeDeep('en', { statusText: '응답 없음', rows: [{ label: '시각', value: '확정' }], label: '주소', name: '실패' })).toEqual({ statusText: 'No answer', rows: [{ label: 'Time', value: '확정' }], label: '주소', name: '실패' });
    // 저장해 둔 카드의 제목은 사용자·모델이 지었을 수 있어 짧으면 그대로다.
    expect(localizeDeep('en', { title: '주소' }, true)).toEqual({ title: '주소' });
    expect(localizeOp('en', { op: 'replace', path: '/rows/0/value', value: '확정' }).value).toBe('확정');
    expect(localizeOp('en', { op: 'replace', path: '/statusText', value: '응답 없음' }).value).toBe('No answer');
  });

  it('긴 글은 곧 끝난다', () => {
    const long = ['가나다라 '.repeat(2000), 'abcd '.repeat(2000), '「가」에서 '.repeat(1500), '님일로확인 '.repeat(1500)];
    for (const text of long) {
      const at = performance.now();
      localize('en', text);
      const ms = performance.now() - at;
      console.log(text.length, text.slice(0, 4), ms.toFixed(1));
      expect(ms).toBeLessThan(500);
    }
  });

  it('카드 번들의 글을 옮기고 식은 남긴다', () => {
    const text = JSON.stringify(localizeBundle('en', findBundle('task-card@1')!));
    expect(text).toContain('Done · {{ fmtAgo(state.finishedAt, now) }}');
    expect(text).toContain("state.status == 'running'");
    expect(text).not.toMatch(/[가-힣]/);
  });
});
