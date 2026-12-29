// 음성 쪽 로그에는 예외의 종류와 코드만 남긴다: 예외 글에는 통화에서 한 말과 번호가 섞일 수 있다.
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('음성 코드는 logFailure 를 쓰지 않는다', () => {
  // 전화의 도구·결과 쪽은 phone/ 에 있다.
  const found = ['../src/', '../../../packages/core/src/phone/'].flatMap((folder) => {
    const dir = new URL(folder, import.meta.url);
    return readdirSync(dir).filter((f) => readFileSync(new URL(f, dir), 'utf8').includes('logFailure'));
  });
  expect(found).toEqual([]);
});
