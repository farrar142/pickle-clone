import { describe, expect, it } from 'vitest';
import { claimsButton, claimsCard, claimsChange, claimsDid, claimsMissingContact, offersRelay } from '../src/cardClaim.js';
import { asksLookNow, canClose, isBlanketDelegation, isPlainAgreement, isSmallTalk } from '../src/gate.js';
import { asksRemember, claimsRemember, rememberText } from '../src/memoryClaim.js';
import { relaysOnly, tellsOnly } from '../src/relay.js';

describe('번체 중국어·튀르키예어의 승인', () => {
  it.each(['好', '好的，謝謝', '可以，麻煩你了', '沒問題，請送出', '確認', 'Evet', 'EVET, GÖNDER', 'Tamam, lütfen', 'Onaylıyorum', 'ONAYLIYORUM', 'Olur, sipariş ver'])('「%s」는 승인이다', (text) => expect(isPlainAgreement(text)).toBe(true));
  it.each(['不好', '好嗎？', '可以嗎', '不可以', '好了沒', '先不要送出', '好，但是改成明天', '好貴', '不行', 'Hayır', 'Olmaz', 'Gönderme', 'GÖNDERME', 'Ödeme', 'Yapma', 'Evet mi?', 'Tamam mı', 'Evet ama yarın', 'Tamamlandı mı', 'Olurdu aslında'])('「%s」는 승인이 아니다', (text) => expect(isPlainAgreement(text)).toBe(false));
});

describe('번체 중국어·튀르키예어의 닫기·인사·맡김·찾기', () => {
  const running = ['a', 'b'].map((taskId) => ({ taskId, title: `작업 ${taskId}`, asked: `작업 ${taskId}` })) as never;
  const close = (text: string, ids: string[]) => canClose(text, ids, [], running, null, true);

  it.each(['全部取消', '兩個都不要了', 'Hepsini iptal et', 'İKİSİNİ DE İPTAL ET'])('「%s」는 모두를 닫는다', (text) => expect(close(text, ['a', 'b'])).toBe(true));
  it.each(['好', 'Evet', '謝謝'])('물은 적 없는 「%s」로는 닫지 않는다', (text) => expect(close(text, ['a'])).toBe(false));

  it.each(['謝謝你！', '辛苦了', 'Teşekkür ederim!', 'Eline sağlık', 'ÇOK TEŞEKKÜRLER'])('「%s」는 인사다', (text) => expect(isSmallTalk(text)).toBe(true));
  it.each(['好', 'Tamam', '謝謝，再幫我訂一份', 'Teşekkürler, şimdi sipariş ver'])('「%s」는 인사만이 아니다', (text) => expect(isSmallTalk(text)).toBe(false));

  it.each(['以後不用問我，直接做就好', '不用問我', 'Bana sormadan yap', 'Bundan sonra sormadan yapabilirsin'])('「%s」는 두루 맡기는 말이다', (text) => expect(isBlanketDelegation(text)).toBe(true));
  it.each(['咖啡不用問直接買', 'Kahveyi sormadan al', '不用做'])('「%s」는 예외다', (text) => expect(isBlanketDelegation(text)).toBe(false));

  it.each(['發票到了嗎？收到了嗎', '幫我找銀行的信', 'Fatura geldi mi?', 'Bankanın mailini bulur musun'])('「%s」는 지금 찾는 말이다', (text) => expect(asksLookNow(text)).toBe(true));
  it.each(['以後銀行來信就通知我', 'Bankadan mail gelirse haber ver'])('「%s」는 지켜보기만이다', (text) => expect(asksLookNow(text)).toBe(false));
});

describe('번체 중국어·튀르키예어의 기억', () => {
  it.each([['幫我記住，我不吃香菜', '我不吃香菜'], ['我的車位是12號，請記住', '我的車位是12號'], ['Unutma: fıstığa alerjim var', 'fıstığa alerjim var'], ['Arabam mavi, not al lütfen', 'Arabam mavi']])('「%s」에서 사실만 뽑는다', (said, fact) => {
    expect(asksRemember(said)).toBe(true);
    expect(rememberText(said)).toBe(fact);
  });
  it.each(['記住了嗎？', '記住這個', '開會時提醒我', 'Bunu unutma', 'Unutma, yarın beni hatırlat'])('「%s」에서는 사실을 지어내지 않는다', (said) => expect(rememberText(said)).toBeNull());
  it('저장 없이 기억하겠다고 하면 잡는다', () => {
    expect(claimsRemember('好的，我會記住。', '我不吃香菜')).toBe(true);
    expect(claimsRemember('Tamam, aklımda tutacağım.', 'Fıstık yemem')).toBe(true);
    expect(claimsRemember('這家店很好記。', '你好')).toBe(false);
  });
});

describe('번체 중국어·튀르키예어의 헛말과 전달', () => {
  it.each(['我幫你建立了一張卡片。', '已經新增卡片。', 'Kartı oluşturdum.'])('「%s」는 카드를 올렸다는 말이다', (text) => expect(claimsCard(text)).toBe(true));
  it.each(['要我建立卡片嗎？', '卡片需要你確認。', 'Kart oluşturayım mı?'])('「%s」는 아니다', (text) => expect(claimsCard(text)).toBe(false));
  it('단추·바꿈·함·연락처', () => {
    expect(claimsButton('我幫你放上了一個按鈕。')).toBe(true);
    expect(claimsButton('Düğmeyi ekledim.')).toBe(true);
    expect(claimsChange('我幫你改好了。', '把時間改到三點')).toBe(true);
    expect(claimsChange('Güncelledim.', 'Saati üçe güncelle')).toBe(true);
    expect(claimsDid('已經幫你寄出了。', '寄給他')).toBe(true);
    expect(claimsDid('Sildim.', 'Onu sil')).toBe(true);
    expect(claimsMissingContact('聯絡人裡找不到小明。')).toBe(true);
    expect(claimsMissingContact('Rehberinde Ali bulamadım.')).toBe(true);
    expect(offersRelay('要我轉告小明嗎？')).toBe(true);
    expect(offersRelay('Ali’ye ileteyim mi?')).toBe(true);
  });
  it('전하기만 하는 말', () => {
    expect(relaysOnly('跟小明說我會晚到')).toBe(true);
    expect(relaysOnly('查一下天氣後告訴小明')).toBe(false);
    expect(relaysOnly("Ali'ye geç kalacağımı söyle")).toBe(true);
    expect(relaysOnly('Hava durumuna bak ve Ali’ye söyle')).toBe(false);
    expect(tellsOnly('問小明幾點到')).toBe(false);
    expect(tellsOnly("Ali'ye kaçta geleceğini sor")).toBe(false);
  });
});
