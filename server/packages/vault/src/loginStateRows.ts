// `vault_login_states` 표.
import { vaultLoginStates, type Db } from '@pickle/db';
import { and, asc, eq } from 'drizzle-orm';
import type { VaultRecord } from './record.js';

export interface LoginStateRow {
  userId: string;
  domain: string;
  keyRecord: VaultRecord;
  objectKey: string;
}

export interface LoginStateRows {
  get(userId: string, domain: string): Promise<LoginStateRow | null>;
  /** 덮어쓴 행의 객체 이름을 돌려준다. */
  put(row: LoginStateRow): Promise<string | null>;
  domains(userId: string): Promise<string[]>;
  users(): Promise<string[]>;
  /** `domain` 이 없으면 그 사용자의 것 전부. 지운 행의 객체 이름을 돌려준다. */
  remove(userId: string, domain?: string): Promise<string[]>;
}

export function dbLoginStateRows(db: Db): LoginStateRows {
  const mine = (userId: string, domain?: string) =>
    and(eq(vaultLoginStates.userId, userId), domain === undefined ? undefined : eq(vaultLoginStates.domain, domain));
  return {
    async get(userId, domain) {
      const [row] = await db.select().from(vaultLoginStates).where(mine(userId, domain));
      return row ? { userId, domain, keyRecord: row.keyRecord as VaultRecord, objectKey: row.objectKey } : null;
    },
    async put(row) {
      return db.transaction(async (tx) => {
        const [before] = await tx.select({ objectKey: vaultLoginStates.objectKey }).from(vaultLoginStates).where(mine(row.userId, row.domain)).for('update');
        await tx
          .insert(vaultLoginStates)
          .values(row)
          .onConflictDoUpdate({
            target: [vaultLoginStates.userId, vaultLoginStates.domain],
            set: { keyRecord: row.keyRecord, objectKey: row.objectKey, updatedAt: new Date() },
          });
        return before?.objectKey ?? null;
      });
    },
    async domains(userId) {
      const rows = await db.select({ domain: vaultLoginStates.domain }).from(vaultLoginStates).where(mine(userId)).orderBy(asc(vaultLoginStates.domain));
      return rows.map((row) => row.domain);
    },
    async users() {
      return (await db.selectDistinct({ userId: vaultLoginStates.userId }).from(vaultLoginStates)).map((row) => row.userId);
    },
    async remove(userId, domain) {
      const rows = await db.delete(vaultLoginStates).where(mine(userId, domain)).returning({ objectKey: vaultLoginStates.objectKey });
      return rows.map((row) => row.objectKey);
    },
  };
}
