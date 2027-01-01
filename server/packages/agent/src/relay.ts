// 말 전하기만 하는 부탁인지 가린다. 그런 부탁은 작업이 아니라 `talk_to_contact` 로 한다.

const KO_VERB = '(?:전해|전달해|말해|알려|물어|여쭤)';
/** 말이 전하거나 묻는 말로 끝난다. */
const KO_END = new RegExp(`${KO_VERB}\\s?(?:줘|줄래|줄\\s?수\\s?있[어을]?|주세요|주라|주겠어|봐|봐\\s?줘|봐\\s?주세요|드려|달라)?(?:요)?[.!~?\\s]*$`);
/** 전하기 앞에 할 일이 붙은 말(「알아보고 …」「찾아서 …」). 「예약했다고」처럼 전할 내용은 아니다. */
const KO_WORK = /(?:찾|알아|조사|검색|확인|정리|예약|주문|결제|구매|요약|비교|읽|골라|계산|추천|작성|다운|보내|물어\s?보)(?:[가-힣]|\s){0,4}?(?:(?<![다라자냐])고(?![가-힣])|서(?![가-힣])|(?:다음|뒤에?|후에?)(?![가-힣]))|그리고|그\s?다음/;

const EN_START = /^\s*(?:(?:please|can you|could you|hey),?\s+)*(?:tell|ask|message|ping|remind|notify|let)\b/i;
const EN_WORK = /\b(?:and|then|after|once|before|when)\b[^.!?]*\b(?:find|search|look|check|research|book|order|buy|reserve|summari[sz]e|compare|read|send|email|pay)\b/i;

const JA_END = /(?:伝えて|伝言して|聞いて|知らせて|言って|教えて)(?:ください|くれる|もらえる|ほしい|欲しい|おいて(?:ください)?)?(?:ね)?[。！!？?\s]*$/;
const JA_WORK = /(?:調べ|探し|検索し|確認し|まとめ|予約し|注文し|比較し|要約し|読ん|送っ)て(?!と|って|ください|もら|ほし|欲し|いい|も|は)/;

const ZH_KANA = /[぀-ヿ]/;
const ZH_MARK = /(?:轉告|轉達|傳話|告訴|跟[^。]{1,12}說|問(?:一下)?)/;
const ZH_WORK = /(?:查|找|搜尋|確認|整理|預訂|訂|結帳|付款|購買|摘要|比較|讀|寫|下載|寄|傳送)[^，,。]{0,6}(?:之後|以後|後|再)|然後|接著|並且/;
const TR_MARK = /(?<!\p{L})(?:söyle|ilet|haber ver|sor|bildir)(?:r misin|ver)?(?!\p{L})/iu;
const TR_WORK = /(?<!\p{L})(?:ve|sonra|ardından|önce)(?!\p{L})/iu;
const isTurkish = (text: string): boolean => /[çğışİöü]/.test(text) && TR_MARK.test(text);

/** [said] 가 한 사람에게 전하거나 묻기만 하는 한 문장인가. 받는 사람은 따로 가린다. */
export function relaysOnly(said: string): boolean {
  const text = said.trim();
  if (!text || /\n|[.!?。！？]\s*\S/.test(text)) return false;
  if (/[가-힣]/.test(text)) return KO_END.test(text) && !KO_WORK.test(text.replace(KO_END, ''));
  if (!ZH_KANA.test(text) && /\p{Script=Han}/u.test(text)) return ZH_MARK.test(text) && !ZH_WORK.test(text);
  if (isTurkish(text)) return !TR_WORK.test(text);
  if (/[぀-ヿ㐀-鿿]/.test(text)) return JA_END.test(text) && !JA_WORK.test(text);
  return EN_START.test(text) && !EN_WORK.test(text);
}

/** 묻는 말 없이 전해 달라는 말인가. */
export function tellsOnly(said: string): boolean {
  if (/[가-힣]/.test(said)) return /(?:전해|전달|말해|알려)/.test(said) && !/물어|여쭤|여쭈/.test(said);
  if (!ZH_KANA.test(said) && /\p{Script=Han}/u.test(said)) return ZH_MARK.test(said) && !/問/.test(said);
  if (isTurkish(said)) return !/(?<!\p{L})sor(?:ar mısın)?(?!\p{L})/iu.test(said);
  if (/[぀-ヿ㐀-鿿]/.test(said)) return /伝え|伝言|知らせ|言って|教えて/.test(said) && !/聞い|聞き|訊/.test(said);
  return /\b(?:tell|message|ping|notify|remind|let)\b/i.test(said) && !/\bask\b/i.test(said);
}
