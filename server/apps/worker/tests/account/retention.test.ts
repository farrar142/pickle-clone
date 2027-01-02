// 관리자 화면이 남기는 것의 보관 기한(명세 24).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminActions, adminSessions, mfaChallenges, staffAccessLogs } from '@pickle/db';
import { sweepAdminRecords } from '../../src/account/retention.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

describe('관리자 기록 청소', () => {
  it('열람 기록과 한 일은 1년, 세션과 2단계 진행은 끝날 때까지 둔다', async () => {
    const userId = await newSettingUser(e);
    const now = new Date('2026-12-21T00:00:00Z');
    const year = 365 * 24 * 60 * 60_000;
    const [old, kept] = [new Date(now.getTime() - year - 1), new Date(now.getTime() - year)];
    for (const createdAt of [old, kept]) {
      await e.t.db.insert(adminActions).values({ adminId: userId, action: 'phone.block', createdAt });
      await e.t.db.insert(staffAccessLogs).values({ staff: userId, targetUserId: userId, reason: '문의', createdAt });
    }
    await e.t.db.insert(adminSessions).values([
      { tokenHash: 'ended', userId, createdAt: old, expiresAt: now },
      { tokenHash: 'alive', userId, createdAt: old, expiresAt: new Date(now.getTime() + 1) },
    ]);

    const flow = { userId, method: 'password', createdAt: old };
    const [ended, alive, app] = [randomUUID(), randomUUID(), randomUUID()];
    await e.t.db.insert(mfaChallenges).values([
      { ...flow, deviceId: ended, admin: true, expiresAt: now },
      { ...flow, deviceId: alive, admin: true, expiresAt: new Date(now.getTime() + 1) },
      // 앱의 진행은 앱의 로그인이 치운다.
      { ...flow, deviceId: app, expiresAt: now },
    ]);

    await sweepAdminRecords(e.t.db, now);

    expect((await e.t.db.select({ device: mfaChallenges.deviceId }).from(mfaChallenges)).map((r) => r.device).sort()).toEqual([alive, app].sort());

    expect((await e.t.db.select({ at: adminActions.createdAt }).from(adminActions)).map((r) => r.at)).toEqual([kept]);
    expect((await e.t.db.select({ at: staffAccessLogs.createdAt }).from(staffAccessLogs)).map((r) => r.at)).toEqual([kept]);
    expect((await e.t.db.select({ hash: adminSessions.tokenHash }).from(adminSessions)).map((r) => r.hash)).toEqual(['alive']);
  });
});
