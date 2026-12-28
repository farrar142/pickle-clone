// 가짜 상대(`PHONE_CARRIER=fake`, 시험·스테이징 전용)일 때만 열리는 것. 운영은 `PHONE_FAKE_ALLOW` 를 비워 모두 닫혀 있다.

type Env = Record<string, string | undefined>;

const processEnv = (): Env => (typeof process === 'undefined' ? {} : process.env);

export function isFakePhone(env: Env = processEnv()): boolean {
  return env.PHONE_CARRIER?.trim() === 'fake' && env.PHONE_FAKE_ALLOW?.trim() === '1';
}

/** 가짜 상대의 번호. 실제로는 없는 국번이라 업체로는 걸지 않는다. */
export const FAKE_PHONE_NUMBER = /^020000\d{4}$/;

/** 시험 시계(`DEV_CLOCK_ALLOW`)를 켠 가짜 상대의 서버: 밤에도 걸고, 같은 번호의 하루 통수는 하루 통수를 따른다. */
export function isPhoneDevClock(env: Env = processEnv()): boolean {
  return env.DEV_CLOCK_ALLOW === '1' && isFakePhone(env);
}
