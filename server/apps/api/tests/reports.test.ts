// 문제 신고와 전체 알림 값(명세 16 §10).
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { artifacts, reports, users, serverLimits } from '@pickle/db';
import { sweepAttachments } from '@pickle/events';
import { storeLimits } from '@pickle/events/testing';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});

const send = (s: Session, payload: object) => h.app.inject({ method: 'POST', url: '/v1/reports', headers: bearer(s), payload });
const stored = (s: Session) => h.t.db.select().from(reports).where(eq(reports.userId, s.user.id));

describe('문제 신고', () => {
  it('종류와 설명 10~2,000자만 받고, 붙인 글은 보낸 때만 저장한다', async () => {
    const s = await newSession(h);
    for (const payload of [{ kind: 'x', body: '가'.repeat(10) }, { kind: 'chat', body: ' 가나다 ' }, { kind: 'chat', body: '가'.repeat(2001) }]) {
      expect((await send(s, payload)).statusCode).toBe(400);
    }
    const r = await send(s, { kind: 'chat', body: '답이 물은 것과 달랐어요', appVersion: '1.2.0', os: 'Android 16', model: 'Pixel' });
    expect(r.statusCode).toBe(201);
    expect(await stored(s)).toEqual([expect.objectContaining({ kind: 'chat', body: '답이 물은 것과 달랐어요', messageText: null, appVersion: '1.2.0', os: 'Android 16', model: 'Pixel' })]);
  });

  it('REPORTS_PER_DAY 가 없으면 건수를 막지 않는다', async () => {
    const s = await newSession(h);
    for (let i = 0; i < 6; i += 1) expect((await send(s, { kind: 'other', body: '같은 문제가 계속 나요' })).statusCode).toBe(201);
  });

  it('옛 앱이 보내는 항목 값과 새 항목(프로필)을 그대로 저장한다', async () => {
    const s = await newSession(h);
    const kinds = ['account', 'chat', 'voice', 'friends', 'privacy', 'profile', 'apps', 'other'];
    for (const kind of kinds) {
      expect((await send(s, { kind, body: '항목마다 하나씩 보내 봐요' })).statusCode).toBe(201);
      // 하루 한도에 걸리지 않게 어제 것으로 돌린다.
      await h.t.db.update(reports).set({ createdAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(reports.userId, s.user.id));
    }
    expect((await stored(s)).map((r) => r.kind).sort()).toEqual([...kinds].sort());
  });

  it('REPORTS_PER_DAY=5 면 사용자 시간대의 하루에 5건이다', async () => {
    h.config.reportsPerDay = 5;
    const s = await newSession(h);
    const report = () => send(s, { kind: 'other', body: '같은 문제가 계속 나요', messageText: '그 답' });
    for (let i = 0; i < 5; i += 1) expect((await report()).statusCode).toBe(201);
    const over = await report();
    expect(over.statusCode).toBe(429);
    expect(over.json().error.code).toBe('report_limit');
    // 어제 것은 세지 않는다.
    await h.t.db.update(reports).set({ createdAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(reports.userId, s.user.id));
    expect((await report()).statusCode).toBe(201);
  });
});

describe('저장한 문제 신고 한도', () => {
  it('저장한 하루 건수를 1분 안에 따른다', async () => {
    h.config.reportsPerDay = null;
    const s = await newSession(h);
    const report = () => send(s, { kind: 'other', body: '같은 문제가 계속 나요' });
    expect((await report()).statusCode).toBe(201);
    try {
      await storeLimits(h.t.db, { reportsPerDay: 1 });
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
      expect((await report()).statusCode).toBe(429);
    } finally {
      vi.useRealTimers();
      await h.t.db.delete(serverLimits);
    }
  });
});

describe('문제 신고의 스크린샷·녹화', () => {
  const upload = async (s: Session, name: string, data: Buffer) => {
    const q = new URLSearchParams({ clientId: randomUUID(), name });
    const r = await h.app.inject({ method: 'POST', url: `/v1/attachments?${q}`, headers: { ...bearer(s), 'content-type': 'application/octet-stream' }, payload: data });
    return (r.json() as { id: string }).id;
  };
  const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.from('\0\0\0\x0dIHDR\0\0\0\x0a\0\0\0\x0a\x08\x02\0\0\0', 'latin1')]);
  const video = Buffer.from('\0\0\0\x18ftypmp42....');

  it('내가 올린 그림·동영상 5개까지 신고에 붙고, 붙은 것은 정리하지 않는다', async () => {
    const s = await newSession(h);
    const report = (attachments: unknown) => send(s, { kind: 'chat', body: '화면이 이렇게 보여요', attachments });
    const ids = [await upload(s, 'a.png', png), await upload(s, 'b.mp4', video)];
    expect((await report([...ids, randomUUID(), randomUUID(), randomUUID(), randomUUID()])).statusCode).toBe(400);
    const others = await upload(await newSession(h), 'c.png', png);
    for (const bad of [others, await upload(s, '메모.txt', Buffer.from('hello'))]) {
      expect((await report([ids[0], bad])).json()).toMatchObject({ error: { code: 'attachment_gone' } });
    }
    expect(await stored(s)).toEqual([]);
    expect((await report(ids)).statusCode).toBe(201);
    const [row] = await stored(s);
    await sweepAttachments({ db: h.t.db, redis: h.redis, store: h.store }, new Date(Date.now() + 25 * 3600_000));
    for (const id of ids) {
      const [a] = await h.t.db.select().from(artifacts).where(eq(artifacts.id, id));
      expect(a).toMatchObject({ reportId: row!.id, deletedAt: null });
    }
    // 한 번 붙은 것은 다른 신고에 다시 붙지 않는다.
    expect((await report([ids[0]])).statusCode).toBe(410);
  });
});

describe('전체 알림', () => {
  it('끄고 켜며, 아래 스위치 값은 남는다', async () => {
    const s = await newSession(h);
    const me = async () => (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().settings;
    expect(await me()).toMatchObject({ notifyAll: true });
    const r = await h.app.inject({ method: 'PUT', url: '/v1/settings/notifications', headers: bearer(s), payload: { all: false } });
    expect(r.json()).toEqual({ all: false, taskDone: true, peer: expect.any(Boolean), progress: true, friendRequest: true, friendAccept: true, chat: true, marketing: false, quiet: true, quietFrom: 23, quietTo: 8 });
    expect(await me()).toMatchObject({ notifyAll: false, notifyTaskDone: true });
    const [u] = await h.t.db.select({ all: users.notifyAll }).from(users).where(eq(users.id, s.user.id));
    expect(u!.all).toBe(false);
  });
});
