import { createDb, databaseUrlFromEnv } from './client.js';
import { runMigrations } from './migrate.js';

let handle;
try {
  handle = createDb(databaseUrlFromEnv(), { max: 1 });
  await runMigrations(handle.db);
  console.log('migrate: 완료');
} catch (e) {
  console.error(`migrate: 실패 — ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally {
  await handle?.close();
}
