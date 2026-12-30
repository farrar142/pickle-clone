// 기억 부탁과 「기억해 둘게」라는 답. 저장하지 않았으면 저장했다고 답하지 않는다.

/** 기억해 달라는 부탁. 「기억해?」처럼 묻는 말은 아니다. */
const ASKS = /기억\s?해\s?(?:둬|두[어세]|줘|줄래|주세요|놔|놓[아으]|달라)|기억해(?=\s*(?:[.!~]|$))|잊지\s?(?:마(?![가-힣])|마세요|마요|말아)|\bplease remember\b|(?:^|[.,!]\s*)(?:remember|don[’']t forget)\b|覚えて(?!る|い[るま])|忘れないで/im;
export const asksRemember = (said: string): boolean => ASKS.test(said);

const TAIL = /[\s.,!~。、]*(?:(?:이거|이건|그거|그건|これ)\s*)?(?:(?:꼭|좀)\s*)?(?:기억\s?해\s?(?:둬|두세요|두어|줘|줄래|주세요|놔|놓아|놓으세요)?요?|잊지\s?(?:마세요|마요|마|말아\s?줘)|(?:please )?(?:remember|don[’']t forget)(?: (?:it|this|that))?|覚えて(?:おいて)?(?:ね|ください)?|忘れないで(?:ね|ください)?)[\s.!~?。！]*$/i;
const HEAD = /^\s*(?:(?:please\s+)?(?:remember|don[’']t forget)(?: that)?[:,]?\s+|(?:꼭\s*)?기억\s?해\s?(?:둬|줘)?\s*[.,:!]\s*)/i;
/** 무엇인지 말에 없거나, 기억이 아니라 알림·당부인 것. */
const NOT_A_FACT = /^(?:이|그|저|방금|아까|this|that|it|これ|それ)[^\s]{0,3}(?:\s+[^\s]{1,3})?$|알려|깨워|remind|知らせ|教えて|앞으로|항상|from now on|これから|[?？]/i;

/** 부탁에서 기억할 내용. 사용자의 말의 부분 문자열이다. 알 수 없으면 null. */
export function rememberText(said: string): string | null {
  const lines = said.split('\n').map((l) => l.trim()).filter(Boolean);
  const at = lines.findLastIndex(asksRemember);
  if (at < 0) return null;
  let text = lines[at]!.replace(TAIL, '').replace(HEAD, '');
  // 「기억해 둬」만 따로 보냈으면 앞의 말이다.
  if (!text) text = lines[at - 1] ?? '';
  else if (text === lines[at]) return null;
  text = text.replace(/[\s.,!~。、！]+$/, '').trim();
  return text.length >= 6 && !NOT_A_FACT.test(text) ? text : null;
}

/** 기억해 뒀다·두겠다는 말. 「기억하고 있어」는 아니다. */
const CLAIMS = /기억해\s?(?:둘게|둘께|뒀|두었|놓을게|놨|놓았|두겠|드릴게|드렸|놓겠)|기억(?:할게|하겠|했어)|\bI(?:'ll|’ll| will) (?:remember|keep that in mind)\b|覚えて(?:おく|おきます|おいた|おきました)|覚えました/i;
/** 「저장했다」는 기억을 부탁받았을 때만 본다. */
const CLAIMS_SAVED = /저장(?:해\s?(?:둘게|뒀|두었|놓|드)|했|할게)|\bI(?:'ve|’ve| have)? (?:saved|noted)\b|保存し(?:ました|ておき)/i;
export const claimsRemember = (reply: string, said: string): boolean => {
  const own = reply.replace(/「[^」]*」/g, '');
  return CLAIMS.test(own) || (asksRemember(said) && CLAIMS_SAVED.test(own));
};
export const REMEMBER_MISSED_TEXT = '저장하지 못했어요. 기억할 내용을 다시 말해 주세요.';
