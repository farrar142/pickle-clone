import { describe, expect, it } from 'vitest';
import { asksLookNow, canClose, isBlanketDelegation, isSmallTalk } from '../src/gate.js';
import { asksToCall } from '../src/phone.js';

describe('영어·일본어의 닫기', () => {
  const running = ['a', 'b'].map((taskId) => ({ taskId, title: `작업 ${taskId}`, asked: `작업 ${taskId}` })) as never;
  const close = (text: string, ids: string[], reply: { text: string; after: ReadonlySet<string> } | null = null) => canClose(text, ids, [], running, reply, true);

  it.each(['Cancel everything', 'Stop all of them', '全部キャンセルして', 'どちらもやめて、全て'])('「%s」는 모두를 닫는다', (text) => expect(close(text, ['a', 'b'])).toBe(true));
  it.each(['Cancel them', 'キャンセルして'])('「%s」는 그만둘 것이 전부일 때 닫는다', (text) => expect(close(text, ['a', 'b'])).toBe(true));
  it.each(['yes', 'thanks', 'はい', 'ありがとう'])('물은 적 없는 「%s」로는 닫지 않는다', (text) => expect(close(text, ['a'])).toBe(false));
  it.each([['Yes please', 'Should I cancel it?'], ['はい、お願いします', 'キャンセルしますか？']])('그만둘지 물은 뒤의 「%s」는 닫는다', (text, asked) => {
    const one = [{ taskId: 'a', title: '작업', asked: '작업' }] as never;
    expect(canClose(text, ['a'], [], one, { text: asked, after: new Set(['a']) }, true)).toBe(true);
    expect(canClose(text, ['a'], [], one, { text: 'Anything else?', after: new Set(['a']) }, true)).toBe(false);
  });
  it('「all right」는 모두가 아니다', () => expect(close('all right', ['a', 'b'])).toBe(false));
});

describe('영어·일본어의 인사·맡김·지금 찾기·전화', () => {
  it.each(['Thanks!', 'ok thank you so much', 'Great job', 'ありがとう', 'お疲れ様です！'])('「%s」는 인사다', (text) => expect(isSmallTalk(text)).toBe(true));
  it.each(['ok', 'Thanks, now order it', 'ありがとう、次はメールを見て'])('「%s」는 인사만이 아니다', (text) => expect(isSmallTalk(text)).toBe(false));

  it.each(["Don't ask me, just do it", 'From now on, do everything without asking', '聞かずにやって', 'これからは確認しないで進めて'])('「%s」는 두루 맡기는 말이다', (text) => expect(isBlanketDelegation(text)).toBe(true));
  it.each(["Don't ask before buying coffee", 'コーヒーは聞かずに買って'])('「%s」는 예외다', (text) => expect(isBlanketDelegation(text)).toBe(false));

  it.each(['Did the invoice arrive?', 'Find the mail from the bank', 'Any new mail from Kim?', '請求書は届いた？', '銀行のメールを探して'])('「%s」는 지금 찾는 말이다', (text) => expect(asksLookNow(text)).toBe(true));
  it.each(['From now on, tell me when the bank writes', '今後、銀行からメールが来たら知らせて'])('「%s」는 지켜보기만이다', (text) => expect(asksLookNow(text)).toBe(false));

  it.each(['Call the dentist and book 3pm', 'Can you phone Mina?', 'Please give the shop a call', 'Book a table by phone', '歯医者に電話して', 'お店に電話で予約して', '歯医者に電話して空きを教えて', 'お店に電話してやっているか知らせて', 'Call the dentist and remind me later'])('「%s」는 전화 부탁이다', (text) => expect(asksToCall(text)).toBe(true));
  it.each(["Don't call, just send the link", "Find the dentist's phone number", 'Remind me to call mom', 'Call it done', 'Search for a shop and call them', '電話番号を教えて', '電話はしないで', '電話するように教えて'])('「%s」는 아니다', (text) => expect(asksToCall(text)).toBe(false));
});
