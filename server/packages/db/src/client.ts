import { eq } from 'drizzle-orm';
import { tasks } from './schema.js';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema.js';

export type Db = NodePgDatabase<typeof schema>;
/** 트랜잭션 안에서도 같은 질의 도구로 쓸 수 있게 Db 와 트랜잭션이 공통으로 가진 부분. */
export type DbExecutor = Pick<Db, 'select' | 'insert' | 'update' | 'delete' | 'execute' | 'transaction'>;

export interface DbHandle {
  db: Db;
  pool: pg.Pool;
  close(): Promise<void>;
}

export function createDb(connectionString: string, opts: { max?: number } = {}): DbHandle {
  const pool = new pg.Pool({ connectionString, max: opts.max ?? 10 });
  const db = drizzle(pool, { schema });
  return { db, pool, close: () => pool.end() };
}

/** 운영 .env 의 DB_* 키에서 접속 문자열을 만든다. DATABASE_URL 이 있으면 그것을 쓴다. */
export function databaseUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  if (env.DATABASE_URL) return env.DATABASE_URL;
  const { DB_USER, DB_PASSWORD, DB_NAME } = env;
  if (!DB_USER || !DB_PASSWORD || !DB_NAME) throw new Error('DATABASE_URL 이 없고 DB_USER·DB_PASSWORD·DB_NAME 도 비어 있다 — 둘 중 하나를 .env 에 채운다');
  const host = env.DB_HOST || '127.0.0.1';
  const port = env.DB_PORT || '5432';
  return `postgres://${encodeURIComponent(DB_USER)}:${encodeURIComponent(DB_PASSWORD)}@${host}:${port}/${encodeURIComponent(DB_NAME)}`;
}

/** 그 작업이 내 PC 에서 도는가(`createQueues` 의 `isPc`). */
export async function isPcTask(db: Db, taskId: string): Promise<boolean> {
  const [t] = await db.select({ pc: tasks.pcTask }).from(tasks).where(eq(tasks.id, taskId));
  return t?.pc === true;
}

/** 연결 하나를 쥐고, 그 연결에 묶은 Db 를 함께 준다: 그 Db 의 트랜잭션에 `client` 로 보낸 질의가 함께 실린다. */
export async function withConnection<T>(db: Db, fn: (bound: Db, client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await (db as Db & { $client: pg.Pool }).$client.connect();
  try {
    return await fn(drizzle(client, { schema }), client);
  } finally {
    client.release();
  }
}
