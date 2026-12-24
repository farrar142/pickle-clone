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

  it('0025 뒤에 앞 판이 옛 값으로만 만든 사용자는 0028 이 베껴 같은 사람으로 로그인한다', async () => {
    const id = await oldUser('during-deploy');
    // 열 추가는 테스트 DB 에 이미 적용돼 있어 베끼는 문장만 다시 돌린다.
    const copy = readFileSync(join(migrationsFolder, '0028_oidc_issuer.sql'), 'utf8').split('--> statement-breakpoint').at(-1)!;
    await h.t.db.execute(sql.raw(copy));
    const before = (await h.t.db.select().from(users)).length;
    expect((await signIn('during-deploy')).ticket).not.toBeNull();
    expect((await h.t.db.select().from(users)).length).toBe(before);
    expect(await rows('during-deploy')).toEqual([[id, 'oidc'], [id, OLD]]);
  });
});
