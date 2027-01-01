// 먼저 말하기의 값과 읽는 모델에 넣지 않는 메일(명세 22 §4·§9). 아직 정해지지 않은 값은 여기서만 바꾼다.
import { isSecretMail, isSensitiveMail } from '@pickle/core/connect/mask.js';

export const DAILY_SUGGESTIONS = 3;
/** 결제·금융·병원 메일을 읽는 모델에 넣는가. */
export const READ_PRIVATE_MAIL = false;
export const CHECK_EVERY_MS = 5 * 60_000;
export const SUGGESTION_TTL_MS = 24 * 3_600_000;
/** 확인이 끊긴 동안 온 메일은 이만큼 안의 것만 본다. */
export const WINDOW_MS = 24 * 3_600_000;

// 한국어·영어·일본어·번체 중국어·튀르키예어. 다 잡지는 못한다.
const SECRET = new RegExp(
  [
    '인증\\s*(번호|코드)|본인\\s*(인증|확인)|비밀번호|암호\\s*(재설정|변경)|로그인',
    'verification|verify|passcode|password|security code|one[- ]?time (code|password)|\\bOTP\\b|sign[- ]?in|log[- ]?in',
    '認証|確認コード|パスワード|ログイン|本人確認|ワンタイム',
    '驗證|认证|密碼|密码|登入|登录',
    'doğrulama|onay kodu|şifre|parola|giriş (yap|kodu|denemesi|bildirimi)|tek kullanımlık',
  ].join('|'),
  'iu',
);
const PRIVATE = new RegExp(
  [
    '명세서|이용\\s*대금|결제|입출금|거래\\s*내역|청구|은행|증권|보험|병원|의원|진료|검진|처방|검사\\s*결과',
    '\\bbank|invoice|receipt|statement|payment|billing|transaction|credit card|insurance|hospital|clinic|medical|prescription|diagnosis|test results?|lab results?',
    'ご?請求|お支払|支払い|明細|入金|出金|口座|銀行|カード利用|保険|病院|クリニック|診療|健診|処方|検査結果',
    '帳單|账单|付款|繳費|缴费|交易明細|銀行|信用卡|保險|醫院|医院|診所|掛號|處方|健檢|檢查結果',
    'fatura|ekstre|ödeme|banka|kredi kart|hesap hareket|sigorta|hastane|klinik|reçete|tahlil|muayene',
  ].join('|'),
  'iu',
);
/** 튀르키예어의 큰 `İ`·`I` 는 `i` 플래그로 맞지 않아 소문자로 바꾼 것도 본다. */
const hits = (rule: RegExp, text: string) => rule.test(text) || rule.test(text.toLocaleLowerCase('tr'));

/** 읽는 모델에 넣지 않는 메일. 인증번호·비밀번호·로그인은 늘 뺀다. */
export function blockedForReader(mail: { from: string; subject: string; snippet: string }): boolean {
  if (isSecretMail(mail) || hits(SECRET, mail.subject) || hits(SECRET, mail.snippet)) return true;
  return !READ_PRIVATE_MAIL && (isSensitiveMail(mail) || hits(PRIVATE, mail.subject) || hits(PRIVATE, mail.from));
}
