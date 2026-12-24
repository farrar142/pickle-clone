import { hash, verify } from '@node-rs/argon2';
import { ApiError } from '../http.js';

/** argon2id(OWASP). 값은 해시 문자열에 남아 나중에 올릴 수 있다. */
const PARAMS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };
const MIN_LENGTH = 10;
const MAX_LENGTH = 128;
/** 프로세스 하나가 동시에 계산하는 해시 수. 넘으면 429. */
const MAX_CONCURRENT = 4;

/** 길이를 채우는 흔한 비밀번호. 소문자로 견준다. */
const COMMON = new Set(
  [
    '0000000000', '1111111111', '0123456789', '1234567890', '0987654321', '9876543210', '1234512345', '1234554321',
    '1122334455', '12345678910', '123456789a', 'a123456789', '1q2w3e4r5t', '1q2w3e4r5t6y', 'q1w2e3r4t5', '1qaz2wsx3edc',
    'qwertyuiop', 'qwerty12345', 'qwerty123456', 'qwer123456', 'asdfghjkl1', 'asdfasdfasdf', 'zxcvbnm123', 'password12',
    'password123', 'password1234', 'passw0rd123', 'p@ssw0rd123', 'iloveyou12', 'iloveyou123', 'abcdefghij', 'abcd123456',
    'abc1234567', 'aa12345678', 'adminadmin', 'administrator', 'welcome123', 'sunshine123', 'princess123', 'football123',
    'baseball123', 'monkey12345', 'dragon12345', 'superman123', 'trustno1234', 'letmein1234', 'changeme123', 'picklepickle',
    'dkssudgktpdy', 'gksdud1234', 'qkqhrhdwn1', 'asdf123456', 'aaaaaaaaaa', 'qqqqqqqqqq',
  ],
);

/** 새 비밀번호의 규칙(명세 09 §5). 조합 규칙은 없다. */
export function checkNewPassword(password: string, email: string): void {
  const length = [...password].length;
  const bad = (message: string) => new ApiError(400, 'password_invalid', message);
  if (length < MIN_LENGTH || length > MAX_LENGTH) throw bad(`비밀번호는 ${MIN_LENGTH}~${MAX_LENGTH}자로 정해 주세요.`);
  if (password.toLowerCase() === email) throw bad('이메일과 다른 비밀번호를 정해 주세요.');
  if (COMMON.has(password.toLowerCase())) throw bad('너무 흔한 비밀번호예요. 다른 것으로 정해 주세요.');
}

let running = 0;

async function gate<T>(work: () => Promise<T>): Promise<T> {
  if (running >= MAX_CONCURRENT) throw new ApiError(429, 'rate_limited', '지금은 바빠요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: 1 }, { 'retry-after': '1' });
  running += 1;
  try {
    return await work();
  } finally {
    running -= 1;
  }
}

export const hashPassword = (password: string): Promise<string> => gate(() => hash(password, PARAMS));

let dummy: Promise<string> | null = null;

/** 계정이 없어도(`stored` 가 null) 해시를 한 번 계산한다: 걸리는 시간으로 있는 주소가 드러나지 않게. */
export function verifyPassword(stored: string | null, password: string): Promise<boolean> {
  return gate(async () => {
    const target = stored ?? (await (dummy ??= hash('no-such-account', PARAMS)));
    const ok = await verify(target, password);
    return ok && stored !== null;
  });
}
