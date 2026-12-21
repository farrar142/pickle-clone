import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createDb, type DbHandle } from '../src/index.js';

export function adminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL 이 없다 — 로컬은 `docker compose up -d db`(compose.yaml) 뒤 .env.example 참고');
  return url;
}

export function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

/** 마이그레이션이 끝난 템플릿 DB 이름. global-setup 이 정해 환경 변수로 넘긴다(실행마다 따로라 동시에 돌려도 안 겹친다). */
export function templateName(): string {
  const name = process.env.PICKLE_TEST_TEMPLATE_DB;
  if (!name) throw new Error('PICKLE_TEST_TEMPLATE_DB 가 없다 — vitest.config.ts 의 globalSetup 으로 돌려야 한다');
  return name;
}

export interface TestDb extends DbHandle {
  url: string;
  drop(): Promise<void>;
}

/** 시험 파일마다 새 데이터베이스를 만든다. 마이그레이션 끝난 템플릿을 복제하고, `migrate:false` 면 빈 DB. */
export async function createTestDb(opts: { migrate?: boolean } = {}): Promise<TestDb> {
  const name = `pickle_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(opts.migrate === false ? `CREATE DATABASE ${name}` : `CREATE DATABASE ${name} TEMPLATE ${templateName()}`);
  await admin.end();
  const url = withDatabase(adminUrl(), name);
  const handle = createDb(url, { max: 5 });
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
