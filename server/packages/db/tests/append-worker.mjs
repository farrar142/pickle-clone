// 별도 프로세스에서 같은 사용자 이벤트를 쓴다. 빌드된 dist 를 쓴다(시험 스크립트가 먼저 빌드한다).
import { sql } from 'drizzle-orm';
import { createDb, appendEvent } from '../dist/index.js';

const { DATABASE_URL, USER_ID, COUNT, TAG } = process.env;
const { db, close } = createDb(DATABASE_URL, { max: 1 });
// 연결을 맺은 뒤 준비됐다고 알리고, 부모가 둘 다 준비된 것을 확인해 보내는 시작 신호(stdin 한 줄)를 기다린다.
await db.execute(sql`select 1`);
process.stdout.write('ready\n');
await new Promise((resolve) => process.stdin.once('data', resolve));
process.stdin.pause(); // 입력을 더 안 받아야 프로세스가 끝난다
const seqs = [];
for (let i = 0; i < Number(COUNT); i++) {
  const ev = await appendEvent(db, USER_ID, 'test.event', { tag: TAG, i });
  seqs.push(ev.seq);
}
await close();
process.stdout.write(`${JSON.stringify(seqs)}\n`);
