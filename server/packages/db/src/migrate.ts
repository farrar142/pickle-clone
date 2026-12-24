import { sql } from 'drizzle-orm';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { fileURLToPath } from 'node:url';
import type { Db } from './client.js';

export const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));

/** 적용 안 된 마이그레이션만 순서대로 적용한다. 다시 불러도 변화 없다. */
export async function runMigrations(db: Db): Promise<void> {
  await migrate(db, { migrationsFolder });
}

/** 이 판에 든 마이그레이션 가운데 DB 에 적용되지 않은 수. */
export async function pendingMigrations(db: Db): Promise<number> {
  const { rows } = await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
  return Math.max(0, readMigrationFiles({ migrationsFolder }).length - Number(rows[0]?.n));
}
