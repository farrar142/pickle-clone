/** 키 없는 서버의 결제 판정. 버튼 이름의 낱말로 진짜 모델과 같은 꼴의 답을 낸다. */
import { PAY_JUDGE_SYSTEM, type PayJudgeInput, type PayVerdict } from '@pickle/agent';
import { MONEY_WORDS } from '@pickle/protocol';

/** 버튼 이름에 덧붙인 조건 안내. 이름의 뜻을 바꾸지 않는다. */
const ASIDE = /\([^)]*\)|（[^）]*）|free\s+cancell?ation|cancel(?:lation)?\s+(?:any\s?time|(?:for\s+)?free)|free\s+to\s+cancel|change\s+any\s?time|(?:무료|언제든(?:지)?)\s*(?:취소|해지|변경)(?:\s*가능)?|(?:취소|해지|변경)\s*(?:가능|무료)|いつでも(?:キャンセル|解約|変更)(?:可能?|OK)?|(?:キャンセル|変更|解約)(?:無料|可能?)/gi;
const headOf = (name: string): string => name.replace(ASIDE, ' ').replace(/\s+/g, ' ').replace(/^[\s,·|/–—-]+|[\s,·|/–—\-!.>›→]+$/g, '').trim();

/** 내는 동사로 시작하면 뒤에 덧붙인 말(view tickets)이 있어도 내는 버튼이다. */
const PAYS_FIRST = /^(?:pay|buy|place)\b(?!.*\b(?:methods?|history)\b)/i;
/** 끝내는 누름일 수도, 보기만 하는 것일 수도 있다. */
const UNSURE = /(?:결제|송금|이체|입금|충전)\s*확인(?:하기)?$|(?:支払い?|決済)(?:の)?確認(?:する)?$|^(?:join|upgrade)\b|업그레이드(?:하기)?$/i;
/** 보거나 고치거나 담거나 고르거나 다음 화면으로 가기만 하는 이름. */
const NOT_FINAL: readonly RegExp[] = [
  /(?:내역|조회|목록|현황|상세|관리|안내|정책|변경|취소|해지|환불|수정|후기|리뷰|상태|검색|정렬|문의(?:\s*신청)?|(?:예약|예매|발권|주문|구매|구입|신청)\s*확인|날짜(?:\s*(?:선택|고르기))?|시간(?:\s*(?:선택|고르기))?|가능\s*(?:시간|날짜|일)(?:\s*(?:선택|확인))?)(?:\s*(?:하기|보기))?(?:\s*\d[\d,]*(?:개|건)?)?$/,
  /결제\s*(?:수단|방법|정보)(?:\s*(?:관리|등록|추가|변경|선택))?$/,
  /담기$|(?:장바구니|카트)(?:\s*(?:보기|가기|이동))?$/,
  /(?:화면|페이지|단계)\s*(?:으)?로(?:\s*(?:가기|이동|넘어가기))?$|(?:하러|으로|로)\s*(?:가기|이동|넘어가기)$|^(?:내|나의)\s*(?:주문|예약|예매|구매|구입|신청)/,
  /\b(?:summary|history|orders|bookings|reservations|purchases|status|details|track(?:ing)?|manage|cancel(?:lation)?|refund|change|modify|methods?|view|reviews?|search|help|support|sort|club|calendar|dates?|availability|inquiry|policy)\b|\badd\b.*\b(?:cart|basket|bag)\b|\b(?:go|proceed|continue)\s+to\b|\bmy (?:order|booking|reservation|purchase)\b/i,
  /履歴|一覧|詳細|管理|キャンセル|取り?消|変更|方法|カート|レビュー|問い合わせ|状況|並び|日時|日付|確認(?:する|へ)?$|(?:へ|に)(?:進む|移動)|手続きへ/,
];

function commits(button: string): boolean {
  const head = headOf(button);
  if (!head) return true;
  if (PAYS_FIRST.test(head)) return true;
  if (NOT_FINAL.some((p) => p.test(head))) return false;
  return UNSURE.test(head) || MONEY_WORDS.some(([words]) => words.test(head));
}

export const isPayCheck = (system: string): boolean => system === PAY_JUDGE_SYSTEM;

export function payCheck(content: string): Array<{ type: 'text'; text: string }> {
  const i = JSON.parse(content) as PayJudgeInput;
  const verdict: PayVerdict = {
    press: commits(i.button) ? 'commit' : 'step',
    relation: i.pressed.length === 0 ? 'none' : !i.button || i.pressed.some((p) => p.button === i.button) ? 'again' : 'next',
    rule: 0,
  };
  return [{ type: 'text', text: JSON.stringify(verdict) }];
}
