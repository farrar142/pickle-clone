// 셀프 서버의 setup 만 쓴다: 접속 코드 계정을 미리 만들고 id 한 줄을 찍는다(모델 다리를 그 계정에만 켠다).
import { createDb, databaseUrlFromEnv } from './client.js';
import { ensureSelfOwner } from './selfOwner.js';

const handle = createDb(databaseUrlFromEnv(), { max: 1 });
try {
  console.log(await ensureSelfOwner(handle.db));
} finally {
  await handle.close();
}
