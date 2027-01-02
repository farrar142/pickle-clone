// 로컬에서는 저장소 뿌리의 .env 에서 시험용 접속 값만 읽는다(이미 있는 환경 변수가 우선).
// 나머지는 읽지 않는다: compose 로 띄우며 생긴 앱 설정이 시험의 기대를 바꾼다.
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

try {
  for (const [key, value] of Object.entries(parseEnv(readFileSync(new URL('../.env', import.meta.url), 'utf8')))) {
    if (/^(TEST_|MINIO_ROOT_|CHROMIUM_)/.test(key)) process.env[key] ??= value;
  }
} catch {
  // .env 가 없으면 환경 변수만 쓴다.
}
