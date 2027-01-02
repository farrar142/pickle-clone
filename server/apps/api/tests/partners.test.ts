// 파트너 서비스와 등록 신청(명세 21 §16.11): 승인 전에는 누구에게도 보이지 않고, 관리자 설정이 없으면 신청 길이 없다.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { partnerApplications } from '@pickle/db';
import { loadMcpSettings } from '@pickle/core/mcp/servers.js';
import { listedServers } from '@pickle/core/mcp/listed.js';
import { loadPartners } from '@pickle/core/partners/services.js';
import { decidePartner } from '../src/admin/partners.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const ADMIN = '11111111-2222-3333-4444-555555555555';
const saved = { url: process.env.PARTNER_CONSULT_URL, stub: process.env.PARTNER_STUB_ALLOW };
let h: Harness;
let off: Harness;
beforeAll(async () => {
  Object.assign(process.env, { PARTNER_CONSULT_URL: 'stub', PARTNER_STUB_ALLOW: '1' });
  h = await createHarness({ admins: new Set([ADMIN]) });
  off = await createHarness();
});
afterAll(async () => {
  for (const [name, value] of [['PARTNER_CONSULT_URL', saved.url], ['PARTNER_STUB_ALLOW', saved.stub]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await h.close();
  await off.close();
});

// 신청의 속도 제한은 Redis 에 남는다. 실행마다 다른 주소를 쓴다.
const ip = `10.${[...randomBytes(3)].join('.')}`;
const post = (app: Harness['app'], url: string, form: Record<string, string>, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url, remoteAddress: ip, headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, payload: new URLSearchParams(form).toString() });
const listed = async () => {
  const me = await newSession(h);
  return (await h.app.inject({ method: 'GET', url: '/v1/partners', headers: bearer(me) })).json().partners as Array<{ id: string; name: string | null; method: string }>;
};
const decide = (id: string, approve: boolean, from: 'pending' | 'approved' = 'pending') => decidePartner(h.t.db, { id, from, approve, by: ADMIN, at: new Date(h.clock.now) });
const form = { name: '<b>가게</b>', kind: 'gift', method: 'browser', url: 'https://shop.example.com', description: '선물을 고른다', contact: '담당자' };

describe('파트너 서비스', () => {
  it('승인한 MCP 방식은 MCP 연결 목록의 줄이 되고 승인 전에는 없다', async () => {
    const [row] = await h.t.db.insert(partnerApplications).values({ ...form, name: '연결 서비스', method: 'mcp', url: 'https://mcp.example.com/mcp' }).returning();
    const settings = loadMcpSettings({});
    expect(await listedServers(h.t.db, settings)).toEqual([]);
    await decide(row!.id, true);
    const [server] = await listedServers(h.t.db, settings);
    expect(server).toMatchObject({ name: '연결 서비스', auth: 'oauth', url: 'https://mcp.example.com/mcp' });
    expect(server!.id).toMatch(/^p-[0-9a-f]{12}$/);
    // 거두면 목록에서 빠지되, 연결해 둔 사람은 끊을 수 있게 남는다.
    await decide(row!.id, false, 'approved');
    expect(await listedServers(h.t.db, settings)).toEqual([]);
    expect(await listedServers(h.t.db, settings, [server!.id])).toEqual([server]);
    await h.t.db.delete(partnerApplications);
  });

  it('계약 주소와 키가 없는 서비스는 없다', () => {
    expect(loadPartners({})).toEqual([]);
    expect(loadPartners({ PARTNER_TRAVEL_URL: 'https://t.example.com' })).toEqual([]);
    expect(loadPartners({ PARTNER_TRAVEL_URL: 'https://t.example.com', PARTNER_TRAVEL_KEY: 'k', PARTNER_GIFT_URL: 'stub', PARTNER_STUB_ALLOW: '1' }).map((s) => s.kind)).toEqual(['travel', 'gift']);
    // 운영에서는 스텁이 목록에 없다.
    expect(loadPartners({ PARTNER_GIFT_URL: 'stub' })).toEqual([]);
  });

  it('관리자를 설정하지 않으면 신청 길이 없다', async () => {
    expect((await off.app.inject({ method: 'GET', url: '/partners/apply' })).statusCode).toBe(404);
    expect((await post(off.app, '/partners/apply', form)).statusCode).toBe(404);
  });

  it('신청은 관리자가 승인해야 목록에 오르고, 내리면 다시 빠진다', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/partners/apply?lang=ja' })).body).toContain('パートナー登録申請');
    expect((await post(h.app, '/partners/apply', { ...form, url: 'http://shop.example.com' })).statusCode).toBe(400);
    expect((await post(h.app, '/partners/apply', form)).statusCode).toBe(200);
    expect((await listed()).map((p) => p.id)).toEqual(['consult']);

    const [row] = await h.t.db.select({ id: partnerApplications.id }).from(partnerApplications);
    expect(await decide(row!.id, true)).toBe(true);
    expect((await listed()).map((p) => p.name)).toEqual([null, form.name]);
    expect(await decide(row!.id, false, 'approved')).toBe(true);
    expect((await listed()).map((p) => p.id)).toEqual(['consult']);
    expect(await h.t.db.select({ by: partnerApplications.decidedBy }).from(partnerApplications)).toEqual([{ by: ADMIN }]);
    expect(await decide('00000000-0000-0000-0000-000000000000', true)).toBe(false);
  });
});
