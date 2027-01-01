import { chromium as playwright } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findChromium, launchChromium, type RunningChromium } from './chromium.js';
import { isSensitive, maskedScreenshot, type MaskCandidate } from '../src/mask.js';

const c = (o: Partial<MaskCandidate>): MaskCandidate => ({ tag: 'div', type: '', autocomplete: '', hint: '', text: '', ...o });

describe('가릴 칸', () => {
  it.each([
    c({ tag: 'input', type: 'password' }),
    c({ tag: 'input', autocomplete: 'cc-number' }),
    c({ tag: 'input', autocomplete: 'section-a one-time-code' }),
    c({ tag: 'input', hint: 'card_no' }),
    c({ text: '4111-1111-1111-1111' }),
    c({ text: '인증번호: 482910' }),
    c({ hint: 'カード番号', text: '5555 12' + '34' }),
    c({ hint: '인증번호', text: '482910' }),
    c({ tag: 'input', hint: 'num2', group: '카드 번호 num1 num2', text: '1234' }),
  ])('가린다 %o', (x) => expect(isSensitive(x)).toBe(true));

  it.each([
    c({ text: '예약 번호 R-12345' }),
    c({ text: '4111-1111-1111-1112' }),
    c({ hint: '좌석', text: '12A' }),
    c({ tag: 'input', type: 'text', hint: '이름', text: '홍길동' }),
    c({ hint: '비밀번호', text: '비밀번호를 바꿔 주세요' }),
  ])('남긴다 %o', (x) => expect(isSensitive(x)).toBe(false));
});

const exe = findChromium();

describe.skipIf(!exe)('화면에서 가릴 칸 찾기', () => {
  let chrome: RunningChromium;
  beforeAll(async () => void (chrome = await launchChromium(exe!)));
  afterAll(() => chrome?.stop());

  it('긴 칸 안에 조각내 그린 카드 번호도 가린다', async () => {
    const browser = await playwright.connectOverCDP(chrome.cdpUrl);
    const page = await browser.contexts()[0]!.newPage();
    await page.setContent(`<div><b>${'결제 안내 '.repeat(20)}</b><span>4111</span> <span>1111</span> <span>1111</span> <span>1111</span></div>`);
    const shown: string[] = [];
    await maskedScreenshot(page, async (text) => (shown.push(text), false));
    // 가리기로 정한 칸의 글은 비밀 값 대조에 넘어가지 않는다.
    expect(shown.filter((t) => t.includes('1111'))).toEqual([]);
    expect(shown.join('')).toContain('결제 안내');
    await browser.close();
  });
});
