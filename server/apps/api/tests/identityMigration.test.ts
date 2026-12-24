import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authIdentities, migrationsFolder, users } from '@pickle/db';
import { appPair, createHarness, login, type Harness } from './helpers.js';

/** 앞 판이 쓰던 공급자 값을 흉내 낸 것. */
const OLD = 'previous-idp';

describe('외부 OIDC 공급자 값 옮기기', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  const rows = async (subject: string) =>
    (await h.t.db.select().from(authIdentities).where(eq(authIdentities.subject, subject))).map((r) => [r.userId, r.provider]).sort();
  const userWith = async (subject: string, providers: string[], issuer: string | null = null) => {
    const [u] = await h.t.db.insert(users).values({}).returning({ id: users.id });
    await h.t.db.insert(authIdentities).values(providers.map((provider) => ({ userId: u!.id, provider, subject, issuer })));
    return u!.id;
  };
  const signIn = (sub: string, inviteToken?: string) => login(h, { challenge: appPair().challenge, sub, inviteToken });
  const migrate = () => h.t.db.execute(sql.raw(readFileSync(join(migrationsFolder, '0029_drop_old_identity.sql'), 'utf8')));

  it('oidc 행이 있는 옛 행만 지우고, 같은 사람으로 로그인하며, 다시 돌려도 같다', async () => {
    const both = await userWith('moved', [OLD, 'oidc']);
    const oldOnly = await userWith('not-copied', [OLD]);
    const inUse = await userWith('second-idp', ['oidc', 'second'], 'https://second.test');
    const self = await userWith('owner', ['self']);
    await migrate();
    await migrate();
    expect(await rows('moved')).toEqual([[both, 'oidc']]);
    expect(await rows('not-copied')).toEqual([[oldOnly, OLD]]);
    expect(await rows('second-idp')).toEqual([[inUse, 'oidc'], [inUse, 'second']]);
    expect(await rows('owner')).toEqual([[self, 'self']]);
    const before = (await h.t.db.select().from(users)).length;
    expect((await signIn('moved')).ticket).not.toBeNull();
    expect((await h.t.db.select().from(users)).length).toBe(before);
  });
});
