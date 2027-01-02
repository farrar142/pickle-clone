// 먼저 말하기의 값과 읽는 모델에 넣지 않는 메일(명세 22 §4·§9). 아직 정해지지 않은 값은 여기서만 바꾼다.
import { isSecretMail } from '@pickle/core/connect/mask.js';
import { SUGGESTION_TTL_MS } from '@pickle/core/base/proactive.js';

export const DAILY_SUGGESTIONS = 3;
export const CHECK_EVERY_MS = 5 * 60_000;
export { SUGGESTION_TTL_MS };
/** 상한을 넘긴 제안이 아침 브리핑이나 다음 날을 기다리는 동안. */
export const HELD_TTL_MS = 48 * 3_600_000;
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
/** 튀르키예어의 큰 `İ`·`I` 는 `i` 플래그로 맞지 않아 소문자로 바꾼 것도 본다. */
const hits = (rule: RegExp, text: string) => rule.test(text) || rule.test(text.toLocaleLowerCase('tr'));

/** 읽는 모델에 넣지 않는 메일: 인증번호·비밀번호·로그인. 병원·결제·금융 메일은 읽는다. */
export function blockedForReader(mail: { from: string; subject: string; snippet: string }): boolean {
  return isSecretMail(mail) || hits(SECRET, mail.subject) || hits(SECRET, mail.snippet);
}

/** 마감 알림: 마감 며칠 전 몇 시에 알리는가. */
export const DEADLINE_AHEAD_DAYS = 3;
export const DEADLINE_RING_TIME = '09:00';
export const DEADLINE_LIMITS = { on: 10, perDay: 2 };
/** 연결 직후에 앞으로 이만큼의 일정에서 마감을 찾는다. */
export const DEADLINE_LOOKAHEAD_DAYS = 60;
