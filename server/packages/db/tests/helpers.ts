import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createDb, runMigrations, type DbHandle } from '../src/index.js';

export function adminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL 이 없다 — 로컬은 `docker compose up -d db`(compose.yaml) 뒤 .env.example 참고');
  return url;
}

function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

export interface TestDb extends DbHandle {
  url: string;
  drop(): Promise<void>;
}

/** 시험마다 새 데이터베이스를 만든다(마이그레이션은 옵션). */
export async function createTestDb(opts: { migrate?: boolean } = {}): Promise<TestDb> {
  const name = `pickle_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = withDatabase(adminUrl(), name);
  const handle = createDb(url, { max: 5 });
  if (opts.migrate !== false) await runMigrations(handle.db);
  return {
    ...handle,
    url,
    async drop() {
      await handle.close();
      const a = new pg.Client({ connectionString: adminUrl() });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.end();
    },
  };
}
