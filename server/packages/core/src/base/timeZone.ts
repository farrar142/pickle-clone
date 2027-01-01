import { eq } from 'drizzle-orm';
import { users } from '@pickle/db';
import { DEFAULT_TIME_ZONE } from '@pickle/protocol';
import type { FeatureDeps } from './feature.js';

export const timeZoneOf = async (deps: Pick<FeatureDeps, 'db'>, userId: string): Promise<string> =>
  (await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).limit(1))[0]?.timezone ?? DEFAULT_TIME_ZONE;
