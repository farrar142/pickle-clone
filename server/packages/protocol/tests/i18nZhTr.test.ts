import { describe, expect, it } from 'vitest';
import { paysFor } from '../src/permissionText.js';
import { CATALOG } from '../src/i18nCatalog.js';
import { CATALOG_ZH_TR } from '../src/i18nCatalogZhTr.js';
import { languageOf, localeOf, localize, localizeDeep } from '../src/i18n.js';

const slots = (text: string): string[] => [...new Set(text.match(/\{\d+\}/g) ?? [])].sort();

describe('번체 중국어·튀르키예어', () => {
  it('Accept-Language 에서 번체 중국어와 튀르키예어를 고른다. 간체는 처음 값이다', () => {
    expect(['zh-Hant', 'zh-TW', 'zh-HK,zh;q=0.9', 'zh-Hant-CN', 'tr-TR', 'zh-CN', 'zh-Hans-TW', 'zh'].map(localeOf)).toEqual(['zh-Hant', 'zh-Hant', 'zh-Hant', 'zh-Hant', 'tr', 'ko', 'ko', 'ko']);
  });

  it('한자만 있는 말은 화면 언어를 따르고, 튀르키예어 글자가 있으면 튀르키예어다', () => {
    expect([languageOf('明天下午開會', 'zh-Hant'), languageOf('明日予約', 'ja'), languageOf('明天')]).toEqual(['zh-Hant', 'ja', 'ja']);
    expect([languageOf('Yarın hava nasıl?'), languageOf('Görüşürüz'), languageOf('Call Jürgen for me'), languageOf('İstanbul 날씨 알려 줘')]).toEqual(['tr', 'tr', 'en', 'ko']);
  });

  it('고정 글, 빈칸, 요일, 카드의 시각을 옮긴다', () => {
    expect(localize('zh-Hant', '로그인이 필요해요.')).not.toMatch(/[가-힣]|sign in/);
    expect(localize('tr', '12월 26일 (토)')).not.toMatch(/[가-힣]/);
    const card = { rows: [{ label: '확정해도 되는 것', value: '12월 26일 (토) 오후 6시 · 홍길동 이름으로', ours: true }] };
    expect(localizeDeep('zh-Hant', card).rows[0]!.value).toBe('12月26日（六） 下午6點 · 以홍길동的名義');
    expect(localizeDeep('tr', card).rows[0]!.value).toBe('26 Ara Cmt 18:00 · 홍길동 adına');
  });

  it('옮긴 글의 빈칸과 줄바꿈은 원문과 같고 한글이 남지 않는다', () => {
    const wrong = CATALOG_ZH_TR.flatMap(([ko, ...texts]) =>
      texts.filter((text) => slots(text).join() !== slots(ko).join() || text.split('\n').length !== ko.split('\n').length || /[가-힣]/.test(text.replace(/「[^」]*」/g, ''))).map((text) => [ko, text]),
    );
    expect(wrong).toEqual([]);
  });

  // 마지막 문구가 들어올 때까지 빠짐은 알리기만 한다.
  it('빠진 글을 알린다', () => {
    const have = new Set(CATALOG_ZH_TR.map(([ko]) => ko));
    const missing = CATALOG.filter(([ko]) => !have.has(ko));
    if (missing.length) console.warn(`번체 중국어·튀르키예어가 없는 서버 글 ${missing.length}건`, missing.slice(0, 20).map(([ko]) => ko));
    expect(CATALOG_ZH_TR.filter(([ko]) => !CATALOG.some(([k]) => k === ko))).toEqual([]);
  });

  it('두 언어의 결제 카드도 돈이 나가는 일로 본다', () => {
    expect(['立即付款', '確認下單', 'Siparişi onayla', '2 kişilik rezervasyon yap', 'Ödemeyi onayla'].map((t) => paysFor([t]))).toEqual([true, true, true, true, true]);
    expect(['查看天氣', 'Ödevi gönder'].map((t) => paysFor([t]))).toEqual([false, false]);
  });
});
