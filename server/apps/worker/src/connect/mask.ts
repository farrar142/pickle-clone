// 바깥 내용을 모델에 넣기 전과 화면에 내기 전에 가리는 함수(명세 06 §6).
import { maskCardNumbers, type MailTopic } from '@pickle/protocol';

export const MASKED_LINK = '(링크)';
export const MASKED_NUMBER = '(번호)';

const TLD = '(?:com|net|org|kr|io|co|me|app|link|ly|gl|gg|to|cc|xyz|info|biz|site|shop|page|dev)';
/** 주소 꼴: 스킴이 있는 것, `www.`, 경로가 붙은 도메인, 흔한 끝을 가진 도메인(메일 주소는 남긴다). */
const LINK = new RegExp(
  [
    String.raw`\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'」』)\]]+`,
    String.raw`\b(?:mailto|tel|sms|intent|market|javascript|data):[^\s<>"'」』)\]]+`,
    String.raw`(?<![@\w.-])www\.[^\s<>"'」』)\]]+`,
    String.raw`(?<![@\w.-])(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"'」』)\]]*`,
    String.raw`(?<![@\w.-])(?:[a-z0-9-]+\.)+${TLD}(?![\w-]|\.\w)`,
  ].join('|'),
  'giu',
);
/** 인증번호 꼴: 5~8자리, 3-3 으로 나눈 6자리. 금액(쉼표·「원」)은 둔다. */
const CODE = /(?<![\d,.])(?:\d{5,8}|\d{3}[ -]\d{3})(?![\d]|[,.]\d|\s*원)/g;
/** 「인증」 근처의 4자리, 글자가 섞인 코드. */
const NEAR_CODE = /((?:인증|확인|보안|승인)\s*(?:번호|코드)|\bcode\b|\bOTP\b|\bPIN\b)([^\n\d]{0,20})([A-Z]{0,3}-?\d[A-Z0-9-]{3,11})/giu;

export const stripLinks = (text: string, to = MASKED_LINK): string => text.replace(/\[([^\]\n]*)\]\([^)\s]*\)/g, '$1').replace(LINK, to);

/** 링크와 번호를 가린다. 읽는 모델에 넣는 바깥 글은 모두 여기를 지난다. */
export const maskOutside = (text: string): string =>
  maskCardNumbers(stripLinks(text).replace(NEAR_CODE, `$1$2${MASKED_NUMBER}`)).replace(CODE, MASKED_NUMBER);

/** 값이 남아야 하는 바깥 글(지켜보는 페이지): 링크·카드 번호·인증 코드만 가리고 다른 숫자는 둔다. */
export const maskKeepingValues = (text: string): string => maskCardNumbers(stripLinks(text).replace(NEAR_CODE, `$1$2${MASKED_NUMBER}`));

/** 서버가 그대로 보여 주는 바깥 값(일정 제목, 보낸이): 가리고, 한 줄로, 길이를 자른다. */
export function outsideLine(text: string, max: number): string {
  const line = maskOutside(text).replace(/\s+/g, ' ').trim();
  return [...line].length > max ? `${[...line].slice(0, max - 1).join('')}…` : line;
}

/** 인증번호·비밀번호·로그인 메일. */
const SECRET_SUBJECT = /인증|비밀번호|암호\s*(재설정|변경)|본인\s*확인|로그인\s*(알림|시도)|verification|verify|password|security code|sign[- ]?in|OTP/i;
/** 결제·금융·병원 메일. 보낸이 또는 제목의 규칙이다. */
const PRIVATE: Record<MailTopic, { from: RegExp; subject: RegExp }> = {
  money: { from: /bank|card|pay(ments?)?@|은행|카드|증권|보험/i, subject: /명세서|이용\s*대금|결제\s*(내역|알림|안내)|입출금|거래\s*내역|청구/i },
  health: { from: /병원|의원|clinic|hospital/i, subject: /진료|검진|처방|검사\s*결과/i },
};
const TOPICS = Object.keys(PRIVATE) as MailTopic[];

export const isSecretMail = (m: { subject: string }): boolean => SECRET_SUBJECT.test(m.subject);
export const topicsOfMail = (m: { from: string; subject: string }): MailTopic[] => TOPICS.filter((t) => PRIVATE[t].subject.test(m.subject) || PRIVATE[t].from.test(m.from));
export const isPrivateSubject = (subject: string): boolean => TOPICS.some((t) => PRIVATE[t].subject.test(subject));

/** 첫 읽기·따라잡기·브리핑 요약에 넣지 않는 메일(명세 06 §6). 다 잡지는 못한다. */
export const isSensitiveMail = (m: { from: string; subject: string }): boolean => isSecretMail(m) || topicsOfMail(m).length > 0;

/** 사용자가 부탁한 말에서 읽는 주제. */
const ASKED: Record<MailTopic, RegExp> = {
  money: /결제|카드|은행|뱅크|출금|입금|이체|송금|대금|청구|명세서|증권|보험|계좌|금융|bank|\bcard\b|payment/i,
  health: /병원|(?<!국회)의원|진료|검진|처방|약국|검사\s*결과|clinic|hospital/i,
};
/** 그 주제를 말한 낱말. */
export const askedWordsIn = (text: string): string[] => TOPICS.flatMap((t) => ASKED[t].exec(text)?.[0] ?? []);
/** 「카드 광고 빼고」는 그 주제를 부탁한 것이 아니다. */
const EXCLUDING = /(빼고|제외(하고)?|말고)$/;

export const askedTopics = (words: readonly string[]): MailTopic[] => TOPICS.filter((t) => words.some((w) => !EXCLUDING.test(w.trim()) && ASKED[t].test(w)));

/** 주제를 말할 뿐 메일을 좁히지 않는 낱말. 이것을 뺀 나머지(「국민」「출금」「검진」)는 보낸이·제목에 있어야 한다. */
const GENERIC = /카드\s?값|결제|카드|은행|병원|의원|금융|보험|증권|계좌|대금|메일|관련|내용|알림|안내|내역|에서|것만|거만|오면|왔는지|오는|있는|관한|관해|대한|쪽/g;
/** 두 글자는 남긴다(「하나은행」의 「하나」). */
const TAIL = /(?<=..)(이나|이랑|랑|하고|[와과이가을를은는도에온것거만나])$/;

export const narrowingWords = (words: readonly string[]): string[] =>
  words.flatMap((w) => w.replace(GENERIC, ' ').split(/\s+/).map((t) => t.replace(TAIL, '').toLowerCase())).filter((t) => [...t].length >= 2);
