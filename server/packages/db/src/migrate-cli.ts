import { createDb, databaseUrlFromEnv } from './client.js';
import { runMigrations } from './migrate.js';

const handle = createDb(databaseUrlFromEnv(), { max: 1 });
try {
  await runMigrations(handle.db);
  console.log('migrate: 완료');
} finally {
  await handle.close();
}
