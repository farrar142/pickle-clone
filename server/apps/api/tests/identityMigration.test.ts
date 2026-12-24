import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authIdentities, migrationsFolder, users } from '@pickle/db';
import { appPair, createHarness, login, newInvite, type Harness } from './helpers.js';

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
  const oldUser = async (subject: string) => {
    const [u] = await h.t.db.insert(users).values({}).returning({ id: users.id });
    await h.t.db.insert(authIdentities).values({ userId: u!.id, provider: OLD, subject });
    return u!.id;
  };
  const signIn = (sub: string, inviteToken?: string) => login(h, { challenge: appPair().challenge, sub, inviteToken });
  const migrate = () => h.t.db.execute(sql.raw(readFileSync(join(migrationsFolder, '0025_external_identity_provider.sql'), 'utf8')));

  it('옛 행은 남기고 oidc 로 베끼며, 셀프 계정은 건드리지 않고 다시 돌려도 같다', async () => {
    const id = await oldUser('moved');
    const [self] = await h.t.db.insert(users).values({}).returning({ id: users.id });
    await h.t.db.insert(authIdentities).values({ userId: self!.id, provider: 'self', subject: 'owner' });
    await migrate();
    await migrate();
    expect(await rows('moved')).toEqual([[id, 'oidc'], [id, OLD]]);
    expect(await rows('owner')).toEqual([[self!.id, 'self']]);
    expect((await signIn('moved')).ticket).not.toBeNull();
  });

  it('옮긴 뒤에 앞 판이 만든 사용자도 초대 없이 로그인하고 새 사용자가 생기지 않는다', async () => {
    const id = await oldUser('during-deploy');
    const before = (await h.t.db.select().from(users)).length;
    expect((await signIn('during-deploy')).ticket).not.toBeNull();
    expect((await h.t.db.select().from(users)).length).toBe(before);
    expect(await rows('during-deploy')).toEqual([[id, OLD]]);
  });

  it('새로 가입한 사용자는 옛 값으로도 남아 앞 판이 찾는다', async () => {
    await oldUser('someone');
    expect((await signIn('newcomer', (await newInvite(h)).token)).ticket).not.toBeNull();
    const mine = await rows('newcomer');
    expect(mine.map((r) => r[1])).toEqual(['oidc', OLD]);
    expect(mine[0]![0]).toBe(mine[1]![0]);
  });
});
