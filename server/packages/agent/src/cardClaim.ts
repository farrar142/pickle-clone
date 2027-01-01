// 「카드를 올렸다」는 말. 카드를 만든 도구가 없는 차례에는 사용자에게 내지 않는다: 알림 문구를 모델이 옮겨 쓰면 카드 없이 된 것처럼 보인다.

/** 지난 일로 말한 것만 본다. 「만들었다면」「올렸군요」「올릴게요」는 아니다. */
const DONE = '(?:어요|습니다|으니|고(?![가-힣])|어(?![가-힣]))';
const CLAIM = new RegExp(
  [
    `카드(?:를|는|도)?\\s*(?:(?:새로|다시|하나)\\s*)?(?:(?:올렸|띄웠|만들었)${DONE}|(?:올려|띄워|만들어)\\s?(?:뒀|두었|놨|놓았|드렸)${DONE})`,
    `카드가\\s*(?:올라갔|떴|만들어졌|생겼)${DONE}`,
    // 이력의 기록 줄을 옮겨 쓴 것.
    `도구를 불러 [^\\n]{0,10}카드가 떴다`,
  ].join('|'),
);

export const CARD_MISSED_TEXT = '카드를 새로 올리지 못했어요. 필요하면 부탁을 다시 말해 주세요.';
/** 다시 시킬 때 덧붙이는 말. */
export const CARD_MISSED_NOTE = '이번 차례에는 카드를 만든 도구가 없다. 부탁이면 도구를 부른다. 앞에 올린 카드를 가리키는 말이면 새로 올렸다고 하지 말고 버튼을 눌러 달라고만 한다.';

const CLAIM_FOREIGN = /\bI(?:'ve|’ve| have)? (?:just )?(?:put up|posted|created|made|added) (?:a |an |the )?(?:new )?(?:[\w-]+ )?card\b|カードを(?:表示し|作成し|作り|出し)(?:ました|ておきました)|(?:已(?:經)?|我)(?:幫你)?(?:新增|建立|發出|放上|做好)(?:了)?(?:一張)?(?:新的)?[^。\n]{0,6}卡片(?!嗎)|kart(?:ı|i|ını)? (?:oluşturdum|ekledim|gönderdim|açtım|hazırladım)/i;

export const claimsCard = (text: string): boolean => CLAIM.test(text) || CLAIM_FOREIGN.test(text);

/** 「단추를 올렸다」는 말. 화면을 여는 도구(`open_screen`)가 만드는 것이 단추다. */
const BUTTON = new RegExp(
  [
    `(?:단추|버튼)(?:를|을|은|는|이|도)?\\s*(?:(?:새로|다시|하나)\\s*)?(?:(?:올렸|띄웠|만들었|붙였)${DONE}|(?:올려|띄워|만들어|붙여)\\s?(?:뒀|두었|놨|놓았|드렸)${DONE})`,
    // 이름은 따옴표로 감싼 것까지 본다(「a "Open phone" button」).
    `\\bI(?:'ve|’ve| have)? (?:just )?(?:put(?: up)?|added|created|posted|made) (?:a |an |the )?(?:[“"‘'][^”"’\\n]{1,30}[”"’'] |(?:[\\w-]+ ){0,2})button\\b`,
    `ボタンを(?:表示し|出し|追加し|作り|作成し)(?:ました|ておきました)`,
    `(?:已(?:經)?|我)(?:幫你)?(?:新增|建立|放上|做好)(?:了)?(?:一個)?[^。\\n]{0,8}按鈕`,
    `(?:düğme|buton)(?:yi|yu|sini)? (?:oluşturdum|ekledim|gönderdim|koydum)`,
  ].join('|'),
  'i',
);
export const claimsButton = (text: string): boolean => BUTTON.test(text);
export const BUTTON_MISSED_TEXT = '단추를 올리지 못했어요. 부탁을 다시 말해 주세요.';
/** 다시 시키는 호출에는 `open_screen` 만 준다. 다리(`claude -p`)와 올라마는 도구를 강제로 고르게 할 수 없다. */
export const BUTTON_MISSED_NOTE = '이번 차례에는 단추를 올린 도구가 없다. 화면을 여는 부탁이면 글로 답하거나 되묻지 말고 지금 open_screen 을 부른다. 앞에서 같은 부탁에 답했어도 다시 부른다. 화면 부탁이 아니면 단추 얘기 없이 답한다.';

const sentences = (text: string): string[] => text.split(/(?<=[.!?。！？\n])/);

/** 앱 화면이나 카드 안의 버튼을 설명하는 문장. 채팅에 올리는 단추가 아니다. */
const ELSEWHERE = /카드|カード|卡片|kart|在設定|設定(?:裡|中)|畫面(?:上|裡|下方|上方)|ayarlar(?:da|dan)|ekran(?:da|daki|ın)|\bcard\b|설정에서|設定で|화면(?:에서|의|에 있는|\s*(?:맨\s*)?(?:아래|밑|위|오른|왼))|画面(?:で|の|にある|下|上)|\b(?:on|in) (?:the |that |your )?(?:[\w'’-]+ ){0,4}(?:screen|page|settings|tab)\b/i;
/** 채팅의 단추를 가리키는 말: 「아래 단추」이거나 「… 열기」 단추. */
const POINTS = new RegExp(
  [
    `(?:(?:아래|밑)(?:의|에 (?:있는|뜬))?\\s*(?:[「"“'][^」"”'\\n]{0,20}[」"”']\\s*)?|[「"“'][^」"”'\\n]{0,20}열기[」"”']\\s*)(?:단추|버튼)`,
    `\\b(?:tap|press|click|use|hit|select)\\b[^\\n]{0,20}?(?:[“"‘']Open [^”"’'\\n]{1,30}[”"’'] button|\\bOpen (?:[\\w-]+ ){1,3}button)`,
    `\\bbutton (?:below|in (?:the|this) chat)\\b`,
    `(?:(?:下|下記|以下)の(?:「[^」\\n]{0,20}」)?|「[^」\\n]{0,20}を開く」)ボタン`,
    `(?:下面|下方)的?(?:「[^」\\n]{0,20}」)?按鈕`,
    `aşağıdaki (?:[“"][^”"\\n]{0,20}[”"] )?(?:düğmeye|butona|düğmesine)`,
  ].join('|'),
  'i',
);
/** 채팅의 단추를 누르라는 말. 이번에도 앞에도 올린 단추가 없으면 누를 것이 없다. */
export const pointsAtButton = (text: string): boolean => sentences(text).some((s) => POINTS.test(s) && !ELSEWHERE.test(s));

/** 화면을 열지 되묻는 말. 되묻지 않고 바로 올려야 한다. */
const OFFERS_SCREEN = /(?:화면|단추|버튼)[^.?!\n]{0,12}?(?:(?:열어|올려|띄워)\s?(?:드릴까|줄까)|(?:열|올릴|띄울)까요)|(?:画面|ボタン)[^。？?\n]{0,12}?(?:開きましょうか|開きますか|出しましょうか|出しますか|表示しましょうか|表示しますか)|(?:要(?:不要)?我(?:幫你)?|需要我(?:幫你)?)[^。？?\n]{0,12}(?:開啟|打開|顯示)[^。？?\n]{0,8}(?:畫面|按鈕)|(?:ekranı|ekran|düğmeyi)[^.?!\n]{0,20}(?:açayım|göstereyim) mı|\b(?:would you like me to|do you want me to|should I|shall I) [^.?!\n]{0,30}?(?:(?:open|add|show|put up)\b[^.?!\n]{0,40}?\b(?:screen|button))/i;
export const offersScreen = (text: string): boolean => OFFERS_SCREEN.test(text);

/** 전할지 되묻는 말. 무슨 말을 전할지 묻는 것은 아니다. */
const OFFERS_RELAY = /(?:전해|전달해)\s?(?:드릴까|줄까)|(?:전할|전달할)까요|お?伝え(?:しますか|しましょうか|ましょうか|ますか)|(?:要(?:不要)?我|需要我)(?:幫你)?(?:轉告|傳話|告訴)|(?:iletey[iİ]m|söyleyey[iİ]m|haber vereyim) mi|\b(?:would you like me to|do you want me to|should I|shall I) (?:tell|send|pass|let)\b/i;
const ASKS_WHAT = /뭐라|무엇|어떻게|何と|何を|どう|什麼|甚麼|怎麼|\bne(?:yi)?\b|nasıl|\bwhat\b/i;
export const offersRelay = (text: string): boolean => sentences(text).some((s) => OFFERS_RELAY.test(s) && !ASKS_WHAT.test(s));
export const RELAY_ASKED_NOTE = '받는 사람이 하나로 정해지고 전할 말이 있으면 되묻지 말고 지금 talk_to_contact 를 부른다(허락은 필요 없다). 여럿이 맞거나 전할 말이 없으면 그것만 묻는다.';

/** 앞서 올린 화면 단추의 이력 줄. 없으면 모델은 도구 없이 올렸다고 한 앞 답을 베낀다. */
export const screenRecordText = (button: string): string => `[기록] 도구를 불러 「${button}」 단추를 올렸다. 다시 부탁하면 open_screen 을 다시 불러야 단추가 뜬다.`;

/** 「걸기」를 눌러 달라는 말. 열린 전화 카드가 없으면 누를 것이 없다. */
export const asksPress = (text: string): boolean =>
  /걸기[」"']?\s*(?:버튼)?\s*(?:을|를)?\s*(?:눌러\s?(?:주|줘)|눌러 ?보)|\b(?:tap|press|click) (?:the )?[“"']?Call\b|「(?:かける|発信)」(?:ボタン)?を(?:押して|タップして)|(?:按|點)(?:一下)?「?撥打|[“"]?Ara[”"]? (?:düğmesine|butonuna) (?:bas|dokun|tıkla)/i.test(text);
export const NO_OPEN_CARD_NOTE = '지금 열려 있는 전화 카드가 없다. 전화 부탁이면 phone_call 을 다시 불러 새로 올린다. 버튼을 눌러 달라고 하지 않는다.';

/** 「바꿨어요·껐어요」. 남이 바꾼 것(「바뀌었어요」)과 앞으로의 말은 아니다. */
const CHANGED = new RegExp(`(?:바꿨|바꾸었|고쳤|수정했|변경했|(?<![가-힣])(?:껐|켰))${DONE}|(?:바꿔|고쳐|수정해|변경해|(?<![가-힣])(?:꺼|켜))\\s?(?:뒀|두었|놨|놓았|드렸)${DONE}`);
/** 바꾸라는 말이나 바꿀지 물은 데 대한 승낙. 「바꿨어?」처럼 묻는 말은 아니다. */
const ASKED_CHANGE = /바꿔|바꾸|바꿀|고쳐|수정|변경|올려|내려|낮춰|높여|늘려|줄여|멈춰|해제|(?<![가-힣])(?:꺼|끄|켜)|^\s*(?:응|네|넵|어|그래|좋아|맞아)(?![가-힣])/;

/**
 * 사용자가 [said] 로 바꾸라고 했는데 [reply] 가 바꿨다고 하는가. 이번 차례에 바꾼 도구가 없을 때만 본다.
 * 「」 안은 옮긴 말이라 보지 않는다.
 */
const ASKED_CHANGE_FOREIGN = /\b(?:change|update|edit|raise|lower|increase|decrease|move|pause|stop|turn (?:on|off))\b|^\s*(?:yes|yeah|ok(?:ay)?|sure)\b|変え|変更|直し|止め|オフ|オン|上げ|下げ|^\s*(?:はい|うん)|改|更新|調整|調高|調低|提高|降低|暫停|停掉|關掉|打開|開啟|^\s*(?:好|可以|對|是)|değiştir|güncelle|düzelt|artır|azalt|durdur|kapat|(?<!\p{L})aç(?!\p{L})|^\s*(?:evet|tamam|olur)/iu;
const CHANGED_FOREIGN = /\bI(?:'ve|’ve| have)? (?:now )?(?:changed|updated|edited|paused|switched|turned (?:it )?(?:on|off))\b|(?:変更し|変え|直し|止め|オンにし|オフにし)(?:ました|ておきました)|(?:已(?:經)?|我)(?:幫你)?(?:更改|修改|改|更新|調整|暫停|停掉|關閉|關掉|開啟|打開)(?:了|好)|(?:değiştirdim|güncelledim|düzelttim|durdurdum|kapattım|açtım)/i;

export const claimsChange = (reply: string, said: string): boolean => {
  const own = reply.replace(/「[^」]*」/g, '');
  return (ASKED_CHANGE.test(said) && CHANGED.test(own)) || (ASKED_CHANGE_FOREIGN.test(said) && CHANGED_FOREIGN.test(own));
};
/** 「보냈·지웠·넣었·보관했·수락했·티켓을 썼어요」(명세 21 §7). */
const DID = new RegExp(`(?:보냈|지웠|삭제했|넣었|옮겼|붙였|보관했|수락했|거절했|티켓을 (?:썼|사용했))${DONE}|(?:보내|지워|넣어|보관해|수락해|거절해)\\s?(?:뒀|두었|놨|놓았|드렸)${DONE}`);
const ASKED_DID = /보내|지워|지우|삭제|넣어|넣고|추가|옮겨|옮기|휴지통|라벨|보관|수락|거절|티켓/;
const DID_FOREIGN = /\bI(?:'ve|’ve| have)? (?:now |just )?(?:sent|deleted|removed|added|archived|accepted|declined|used (?:a|the|your) ticket)\b|(?:送り|送信し|削除し|消し|追加し|入れ|アーカイブし|承諾し|辞退し|チケットを使い)(?:ました|ておきました)|(?:已(?:經)?|我)(?:幫你)?(?:傳送|寄出|寄了|送出|刪除|刪掉|新增|加入|封存|接受|拒絕|使用(?:了)?(?:一張)?券)(?:了|好)?|(?:gönderdim|sildim|ekledim|arşivledim|kabul ettim|reddettim|biletini kullandım)/i;
const ASKED_DID_FOREIGN = /\b(?:send|delete|remove|add|put|archive|accept|decline|ticket)\b|送っ|送信|消し|削除|追加|入れ|アーカイブ|承諾|参加|辞退|チケット|傳|寄|送|刪|新增|加入|封存|接受|拒絕|券|gönder|(?<!\p{L})sil(?!\p{L})|ekle|arşivle|kabul|reddet|bilet/iu;

export const claimsDid = (reply: string, said: string): boolean => {
  const own = reply.replace(/「[^」]*」/g, '');
  return (ASKED_DID.test(said) && DID.test(own)) || (ASKED_DID_FOREIGN.test(said) && DID_FOREIGN.test(own));
};
export const DID_MISSED_TEXT = '하지 못했어요. 무엇을 할지 다시 말해 주세요.';

export const CHANGE_MISSED_TEXT = '바꾸지 못했어요. 무엇을 어떻게 바꿀지 다시 말해 주세요.';
export const CHANGE_MISSED_NOTE = '이번 차례에는 무엇을 바꾼 도구가 없다. 바꾸라는 말이면 도구를 부른다. 바꿀 수 없으면 바꾸지 못했다고 말한다.';
export const RECORD_COPIED_NOTE = '「[기록]」 줄은 시스템이 남긴 것이라 답으로 내지 않는다. 옮겨 적지 말고 사용자에게 할 말을 적는다.';

/** 「연락처에 없다·찾지 못했다」는 말. 「없는 사람에게는」 같은 일반 규칙과 조건문은 아니다. */
const NO_CONTACT = new RegExp(
  [
    `(?:연락처|주소록)(?:\\s?목록)?(?:에|에서|엔|에선|에는|에서는|에도|에서도)(?![가-힣])[^.?!。\\n]{0,40}?(?:(?<!수 ?)없(?:어|습|네|었|다(?!면)|으(?!면))|없는 (?:것|듯|이름)|없는 (?:분|사람)(?:이|인|으로|입|이에|이라)|찾지 ?못|찾을 수(?:가)? ?없|안 ?보|보이지 ?않|검색되지|등록(?:되어|돼) ?있지 ?않)`,
    `연락처(?:를|는|가|도)? ?(?:찾지 ?못|찾을 수(?:가)? ?없)`,
    `(?:連絡先|アドレス帳)(?:一覧)?(?:に|で|の中)[^.?!。？！\\n]{0,30}?(?:見つかりません|見つかりませんでした|見つからな|ありません|いません|いらっしゃいません|登録されていません|見当たりません|いない(?!人|方|相手|場合))`,
    `\\b(?:couldn't|could not|can't|cannot|didn't|did not|wasn't able to|was unable to) find\\b[^.?!\\n]{0,60}?\\b(?:contacts|address book|phone ?book)\\b`,
    `(?:聯絡人|通訊錄)(?:清單)?(?:裡|中|裏)?(?![^。\\n]{0,30}的人)[^。？?\\n]{0,30}?(?:找不到|沒有找到|查無|沒有(?!的話)|不在)`,
    `(?:rehberde|rehberinde|kişilerde|kişilerinde)[^.?!\\n]{0,40}?(?:bulamadım|bulunamadı|yok(?!sa)|kayıtlı değil)`,
    `^(?![^\\n]*\\b(?:if|people|anyone who|someone who)\\b)[^.?!\\n]*?(?:\\b(?:isn't|is not|aren't|not|don't (?:see|have)|do not (?:see|have))\\b[^.?!\\n]{0,40}?\\bin (?:your |the )?(?:contacts|address book|phone ?book)\\b|\\bno (?:contact|one) (?:named|called)\\b|\\b(?:contacts|address book|phone ?book) (?:don't|doesn't|does not|do not) (?:include|have|list)\\b)`,
  ].join('|'),
  'i',
);
export const claimsMissingContact = (text: string): boolean => sentences(text.replace(/「[^」]*」/g, '').replace(/’/g, "'")).some((s) => NO_CONTACT.test(s));
export const CONTACT_MISSED_TEXT = '연락처를 확인하지 못했어요. 다시 말해 주세요.';
/** 다시 시키는 호출에는 `find_phonebook` 만 준다. */
export const CONTACT_MISSED_NOTE = '이번 차례에는 연락처를 찾지 않았다. 없다고 답하지 말고 지금 find_phonebook 을 부른다.';

/** 앞선 알림 말풍선을 모델 이력에 실을 때의 줄. 알림 글을 그대로 실으면 모델이 도구 없이 옮겨 쓴다. */
export const cardRecordText = (kind: '전화' | '연습 전화' | '화면'): string => `[기록] 도구를 불러 ${kind} 카드가 떴다(알림은 서버가 냈다). 새 부탁은 도구를 다시 불러야 카드가 뜬다.`;

/** 흘려 내는 글을 문장째 보고, 카드를 올렸다는 문장은 내지 않는다. */
export function cardClaimGate(emit: (chunk: string) => void, untrue: (sentence: string) => boolean = claimsCard): { push(chunk: string): void; end(): void; claimed(): boolean } {
  let held = '';
  let claimed = false;
  const out = (sentence: string) => {
    if (untrue(sentence)) claimed = true;
    else if (sentence) emit(sentence);
  };
  return {
    push(chunk) {
      held += chunk;
      for (let end = /[.!?…。！？\n]/.exec(held); end; end = /[.!?…。！？\n]/.exec(held)) {
        out(held.slice(0, end.index + 1));
        held = held.slice(end.index + 1);
      }
    },
    end() {
      out(held);
      held = '';
    },
    claimed: () => claimed,
  };
}
