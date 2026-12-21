// 별도 프로세스에서 같은 사용자 이벤트를 쓴다. 빌드된 dist 를 쓴다(시험 스크립트가 먼저 빌드한다).
import { createDb, appendEvent } from '../dist/index.js';

const { DATABASE_URL, USER_ID, COUNT, TAG, START_AT } = process.env;
const { db, close } = createDb(DATABASE_URL, { max: 1 });
// 두 프로세스가 같은 순간에 시작하도록 맞춘다.
const wait = Number(START_AT) - Date.now();
if (wait > 0) await new Promise((r) => setTimeout(r, wait));
const seqs = [];
for (let i = 0; i < Number(COUNT); i++) {
  const ev = await appendEvent(db, USER_ID, 'test.event', { tag: TAG, i });
  seqs.push(ev.seq);
}
await close();
process.stdout.write(JSON.stringify(seqs));
