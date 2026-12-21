import { parseArgs } from 'node:util';
import { createDb, databaseUrlFromEnv } from './client.js';
import { issueInvites } from './invites.js';

// 사용: pnpm invite -- [--count 5] [--by 이름]
const { values } = parseArgs({ options: { count: { type: 'string', default: '1' }, by: { type: 'string' } } });
const count = Number(values.count);
if (!Number.isInteger(count) || count < 1 || count > 1000) {
  console.error('invite: --count 는 1~1000 정수');
  process.exit(1);
}
const handle = createDb(databaseUrlFromEnv(), { max: 1 });
try {
  for (const code of await issueInvites(handle.db, count, values.by ?? null)) console.log(code);
} finally {
  await handle.close();
}
