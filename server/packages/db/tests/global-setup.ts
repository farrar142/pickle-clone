import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createDb, runMigrations } from '../src/index.js';
import { adminUrl, templateName, withDatabase } from './helpers.js';

// 마이그레이션을 끝낸 템플릿 DB 를 한 번 만든다. 시험 파일은 이것을 복제해 쓴다.
export async function setup(): Promise<void> {
  process.env.PICKLE_TEST_TEMPLATE_DB = `pickle_tpl_${randomBytes(4).toString('hex')}`;
  const name = templateName();
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const handle = createDb(withDatabase(adminUrl(), name), { max: 1 });
  await runMigrations(handle.db);
  await handle.close();
}

export async function teardown(): Promise<void> {
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${templateName()} WITH (FORCE)`);
  await admin.end();
}
