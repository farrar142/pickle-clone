// 관리자 화면의 문제 신고 칸(명세 24): 목록, 상세, 확인함, 첨부.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { artifacts, pickles, reports, users } from '@pickle/db';
import { newAdminSession } from '../src/admin/session.js';
import { createHarness, type Harness } from './helpers.js';

const admins = new Set<string>();
let h: Harness;
let adminId: string;

beforeAll(async () => {
  h = await createHarness({ admins });
  adminId = await person({ name: '운영자' });
  admins.add(adminId);
});
afterAll(async () => {
  await h.close();
});
beforeEach(async () => {
  await h.t.db.delete(reports);
});

async function person(o: Partial<typeof users.$inferInsert> & { pickleId?: string } = {}): Promise<string> {
  const { pickleId, ...columns } = o;
  const [user] = await h.t.db.insert(users).values({ onboardingStep: 'done', ...columns }).returning({ id: users.id });
  if (pickleId) await h.t.db.insert(pickles).values({ userId: user!.id, contactId: pickleId });
  return user!.id;
}

async function report(userId: string, o: Partial<typeof reports.$inferInsert> = {}): Promise<string> {
  const [row] = await h.t.db.insert(reports).values({ userId, kind: 'chat', body: '답이 물은 것과 달랐어요', createdAt: new Date(h.clock.now), ...o }).returning({ id: reports.id });
  return row!.id;
}

const PNG = Buffer.from('\x89PNG\r\n\x1a\n0123456789', 'latin1');

async function file(userId: string, reportId: string | null, o: Partial<typeof artifacts.$inferInsert> = {}): Promise<string> {
  const objectKey = `users/${userId}/${randomUUID()}`;
  await h.store.put(objectKey, PNG, o.mime ?? 'image/png');
  const [row] = await h.t.db.insert(artifacts).values({ userId, reportId, name: '화면.png', mime: 'image/png', size: PNG.length, objectKey, clientId: randomUUID(), ...o }).returning({ id: artifacts.id });
  return row!.id;
}

const cookie = async () => `__Host-pickle_admin=${await h.t.db.transaction((tx) => newAdminSession(tx, { now: () => h.clock.now } as never, adminId))}`;
const get = async (url: string, headers: Record<string, string> = {}) => h.app.inject({ method: 'GET', url, headers: { cookie: await cookie(), ...headers } });
const post = async (url: string) => h.app.inject({ method: 'POST', url, headers: { cookie: await cookie(), 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' }, payload: '' });

const badge = (body: string) => Number(/href="\/admin\/reports"[^>]*>문제 신고(?: <span class="n">(\d+))?/.exec(body)![1] ?? 0);
const linked = (body: string) => [...body.matchAll(/class="row" href="\/admin\/reports\/([0-9a-f-]{36})/g)].map((m) => m[1]!);
const seenAt = async (id: string) => (await h.t.db.select({ at: reports.seenAt }).from(reports).where(eq(reports.id, id)))[0]!.at;

describe('목록', () => {
  it('없으면 아직 없어요', async () => {
    const res = await get('/admin/reports');
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('아직 없어요');
  });

  it('새것부터 종류·시각·첫 줄·상태를 보이고 50개씩 빠짐·겹침 없이 잇는다', async () => {
    const user = await person();
    // 같은 때의 것이 쪽 경계에 걸치게 둘씩 같은 시각이다.
    const rows = await h.t.db
      .insert(reports)
      .values(Array.from({ length: 103 }, (_, i) => ({ userId: user, kind: 'voice' as const, body: `${i}번 첫 줄\n둘째 줄`, createdAt: new Date(h.clock.now - Math.floor((i + 1) / 2) * 1000) })))
      .returning({ id: reports.id, createdAt: reports.createdAt });
    const order = rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1)).map((r) => r.id);

    const first = await get('/admin/reports');
    expect(linked(first.body)).toEqual(order.slice(0, 50));
    expect(first.body).toContain('<span class="chip r">새 신고</span><span>음성·아바타</span><span class="s">오늘 ');
    expect(first.body).toContain('<div class="s one">0번 첫 줄</div>');
    expect(first.body).not.toContain('둘째 줄');
    expect(first.body).toContain('href="/admin/reports?show=100#more"');
    expect(badge(first.body)).toBe(103);
    expect(linked((await get('/admin/reports?show=100')).body)).toEqual(order.slice(0, 100));
    const all = await get('/admin/reports?show=150');
    expect(linked(all.body)).toEqual(order);
    expect(all.body).not.toContain('더 보기');
  });
});

describe('상세', () => {
  it('글·첨부·말풍선·보낸 사람·기기를 보이고 사용자 보기로 간다', async () => {
    const user = await person({ name: '<script>이름</script>', pickleId: 'REPORTAAA2' });
    const id = await report(user, { body: '<script>글</script>\n둘째 줄', messageText: '카드는 4111 1111 1111 1111 이고 비밀번호: hunter22 예요', appVersion: '0.1.779', os: 'Android 16', model: '<script>기기</script>' });
    const image = await file(user, id);
    const video = await file(user, id, { mime: 'video/mp4', name: 'a.mp4' });
    const flagged = await file(user, id, { scan: 'flagged' });
    const deleted = await file(user, id, { deletedAt: new Date(h.clock.now) });

    const res = await get(`/admin/reports/${id}`);
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('<script>');
    expect(res.body).toContain('&#60;script&#62;글&#60;/script&#62;\n둘째 줄');
    expect(res.body).toContain('&#60;script&#62;이름&#60;/script&#62; · REPORTAAA2');
    expect(res.body).toContain('Android 16 · &#60;script&#62;기기');
    expect(res.body).toContain('<dd>0.1.779</dd>');
    expect(res.body).toContain(`<img src="/admin/reports/${id}/files/${image}" alt="그림 1">`);
    expect(res.body).toContain(`src="/admin/reports/${id}/files/${video}" aria-label="동영상 1"`);
    expect(res.body).toContain('위험한 파일로 보여 열 수 없어요');
    expect(res.body).toContain('지워진 파일');
    expect(res.body).not.toContain(flagged);
    expect(res.body).not.toContain(deleted);
    expect(res.body).toContain('함께 보낸 말풍선');
    expect(res.body).not.toContain('4111');
    expect(res.body).not.toContain('hunter22');
    expect(res.body).toContain(`href="/admin/users/${user}#user"`);
  });

  it('지우는 중이거나 지운 사람의 신고도 깨지지 않는다', async () => {
    const leaving = await person({ name: '떠나는 사람', deletingAt: new Date(h.clock.now) });
    const gone = await person({ deletedAt: new Date(h.clock.now) });
    for (const user of [leaving, gone]) {
      const id = await report(user);
      const res = await get(`/admin/reports/${id}`);
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('<dd>지운 계정</dd>');
      expect(res.body).not.toContain('사용자 보기');
    }
    // 계정을 지우면 신고도 함께 지워진다.
    const [left] = linked((await get('/admin/reports')).body);
    await h.t.db.delete(users).where(eq(users.id, leaving));
    await h.t.db.delete(users).where(eq(users.id, gone));
    expect((await get('/admin/reports')).body).toContain('아직 없어요');
    expect((await get(`/admin/reports/${left}`)).statusCode).toBe(404);
  });

  it('없는 신고는 404', async () => {
    for (const id of [randomUUID(), 'x']) {
      expect((await get(`/admin/reports/${id}`)).statusCode).toBe(404);
      expect((await post(`/admin/reports/${id}/seen`)).statusCode).toBe(404);
    }
  });
});

describe('확인함', () => {
  it('수가 줄고, 다시 눌러도 처음 확인한 때가 남는다', async () => {
    const user = await person();
    const id = await report(user);
    await report(user);
    const image = await file(user, id);
    expect(badge((await get(`/admin/reports/${id}`)).body)).toBe(2);

    const first = new Date(h.clock.now);
    const res = await post(`/admin/reports/${id}/seen`);
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe(`/admin/reports/${id}`);
    h.clock.now += 60_000;
    expect((await post(`/admin/reports/${id}/seen`)).statusCode).toBe(303);
    expect(await seenAt(id)).toEqual(first);

    const after = await h.app.inject({ method: 'GET', url: res.headers.location as string, headers: { cookie: `${await cookie()}; ${[res.headers['set-cookie']].flat()[0]!.split(';')[0]}` } });
    expect(badge(after.body)).toBe(1);
    expect(after.body).toContain('role="status"');
    expect(after.body).toContain('<span class="chip">확인함</span>');
    expect(after.body).toContain(`/files/${image}`);
    expect(after.body).not.toContain('확인함으로 바꾸기');
  });

  it('다른 사이트에서 온 것과 세션 없는 것은 바꾸지 못한다', async () => {
    const id = await report(await person());
    expect((await h.app.inject({ method: 'POST', url: `/admin/reports/${id}/seen`, headers: { cookie: await cookie(), 'sec-fetch-site': 'cross-site' } })).statusCode).toBe(403);
    expect((await h.app.inject({ method: 'POST', url: `/admin/reports/${id}/seen`, headers: { 'sec-fetch-site': 'same-origin' } })).headers.location).toBe('/admin');
    expect(await seenAt(id)).toBeNull();
  });
});

describe('첨부', () => {
  it('그 신고의 파일만, 관리자 세션으로만 내고 페이지로 해석되지 않게 한다', async () => {
    const user = await person();
    const id = await report(user);
    const other = await report(user);
    const image = await file(user, id);
    const url = (reportId: string, fileId: string) => `/admin/reports/${reportId}/files/${fileId}`;

    const res = await get(url(id, image));
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload).toEqual(PNG);
    expect(res.headers).toMatchObject({
      'content-type': 'image/png',
      'content-security-policy': "default-src 'none'; sandbox",
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'same-origin',
      'cache-control': 'no-store',
    });

    for (const bad of [url(other, image), url(id, await file(user, other)), url(id, await file(user, null)), url(id, randomUUID()), url(id, 'x'), url('x', image)]) {
      expect((await get(bad)).statusCode, bad).toBe(404);
    }
    const anonymous = await h.app.inject({ method: 'GET', url: url(id, image) });
    expect(anonymous.statusCode).toBe(303);
    expect(anonymous.rawPayload.includes(PNG)).toBe(false);
    expect((await get(url(id, await file(user, id, { scan: 'flagged' })))).statusCode).toBe(403);
    expect((await get(url(id, await file(user, id, { deletedAt: new Date(h.clock.now) })))).statusCode).toBe(404);

    // 그림·동영상으로 내는 꼴이 아니면 브라우저가 열지 않고 내려받는다.
    const svg = await get(url(id, await file(user, id, { mime: 'image/svg+xml' })));
    expect(svg.headers).toMatchObject({ 'content-type': 'application/octet-stream', 'content-disposition': 'attachment' });
  });

  it('동영상의 부분 요청에 답한다', async () => {
    const user = await person();
    const id = await report(user);
    const url = `/admin/reports/${id}/files/${await file(user, id, { mime: 'video/mp4' })}`;
    const part = async (range: string) => {
      const res = await get(url, { range });
      return [res.statusCode, res.headers['content-range'], res.rawPayload.toString('latin1')];
    };
    const all = PNG.toString('latin1');
    const n = PNG.length;
    expect(await part('bytes=2-5')).toEqual([206, `bytes 2-5/${n}`, all.slice(2, 6)]);
    expect(await part('bytes=10-')).toEqual([206, `bytes 10-${n - 1}/${n}`, all.slice(10)]);
    expect(await part('bytes=-4')).toEqual([206, `bytes ${n - 4}-${n - 1}/${n}`, all.slice(-4)]);
    expect((await part(`bytes=${n}-`))[0]).toBe(416);
    expect((await part('bytes=0-1,3-4'))[0]).toBe(200);
  });

  it('저장소를 읽지 못해도 신고의 나머지는 보인다', async () => {
    const user = await person();
    const id = await report(user);
    const image = await file(user, id);
    const broken = vi.spyOn(h.store, 'getStream').mockRejectedValue(new Error('down'));
    try {
      expect((await get(`/admin/reports/${id}/files/${image}`)).statusCode).toBe(503);
      expect((await get(`/admin/reports/${id}`)).body).toContain('답이 물은 것과 달랐어요');
    } finally {
      broken.mockRestore();
    }
  });
});
