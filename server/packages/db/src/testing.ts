import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createDb, runMigrations, type DbHandle } from './index.js';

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
  // 버릴 DB 라 커밋이 디스크에 닿기를 기다리지 않는다. 다른 시험 파일의 DROP DATABASE 는 체크포인트를 강제하고,
  // 그동안 동기 커밋은 쓰기마다 수백 ms 씩 밀린다(나란히 도는 패키지가 같은 서버를 쓴다).
  await admin.query(`ALTER DATABASE ${name} SET synchronous_commit = off`);
  await admin.end();
  const url = withDatabase(adminUrl(), name);
  const handle = createDb(url, { max: 5 });
  // pool.end() 는 소켓이 닫히기를 기다리지 않는다. 닫히는 중에 FORCE 가 끊으면 57P01 이 처리 안 된 오류가 된다.
  const closed: Promise<void>[] = [];
  handle.pool.on('connect', (client) => closed.push(new Promise((resolve) => client.once('end', () => resolve()))));
  return {
    ...handle,
    url,
    async drop() {
      await handle.close();
      await Promise.all(closed);
      const a = new pg.Client({ connectionString: adminUrl() });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.end();
    },
  };
}

/** vitest globalSetup 용: 마이그레이션을 끝낸 템플릿 DB 를 한 번 만든다. 시험 파일은 이것을 복제해 쓴다. */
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
