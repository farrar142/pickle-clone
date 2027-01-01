// `main.ts` 의 첫 import 여야 한다. 환경값을 읽는 모듈보다 먼저 돈다.
import { dropStubs } from '@pickle/protocol';

const dropped = dropStubs(process.env);
if (dropped.length > 0) console.warn('STUB_ALLOW=1 이 아니라 끈 스텁', dropped.join(', '));
