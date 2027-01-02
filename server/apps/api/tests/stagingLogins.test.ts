// `scripts/staging/check.mjs` 의 로그인 시작 횟수: 처음 실행도 되풀이 실행도 IP 당 10분 한도(60) 아래 45번 안이다.
// 26번(관리자 화면)이 항목 안에서 더 하는 7번(시험 계정 셋의 가입과 삭제, 관리자 로그인)은 여기서 세지 않는다. 더해도 60 아래다.
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { authIdentities, issueInvites } from '@pickle/db';
import { DELETED_USER_NAME } from '@pickle/protocol';
import { FakeLoginStateStore, FakeSecretVault, FakeUseLogReader } from '@pickle/vault/testing';
// @ts-expect-error 타입 없는 스크립트
import { deletionCheck } from '../../../../scripts/staging/deletion.mjs';
// @ts-expect-error 타입 없는 스크립트
import { lastLine, onlyOf, usersFor } from '../../../../scripts/staging/plan.mjs';
// @ts-expect-error 타입 없는 스크립트
import { openSession, signIn } from '../../../../scripts/staging/signIn.mjs';
// @ts-expect-error 타입 없는 스크립트
import { transferCheck } from '../../../../scripts/staging/transfer.mjs';
import { startDevIdp } from '../src/dev/devIdp.js';
import { createHarness, oidcAt, type Harness } from './helpers.js';

let h: Harness;
let idp: Awaited<ReturnType<typeof startDevIdp>>;
let api: string;
let starts = 0;

beforeAll(async () => {
  idp = await startDevIdp({ clientId: 'client-1', clientSecret: 'secret-1', redirectUri: 'https://pickle.test/auth/callback', port: 0 });
  h = await createHarness({ oidc: oidcAt(idp.url) }, { vault: { secrets: new FakeSecretVault(), loginStates: new FakeLoginStateStore(), logs: new FakeUseLogReader() } });
  api = await h.app.listen({ port: 0, host: '127.0.0.1' });
  const real = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (String(input).startsWith(`${api}/auth/start`)) starts++;
    return real(input, init);
  });
});
afterAll(async () => {
  vi.restoreAllMocks();
  await h.close();
  await idp.close();
});

const signal = () => new AbortController().signal;

/** 계정 삭제 항목을 실제 로그인으로 돌린다. 온보딩·채팅·worker 가 하는 일은 흉내 낸다. */
async function deletion(sub: string, peerSub: string, invites: string[], fresh: boolean) {
  await openSession({ api, sub: peerSub, invites, signal: signal(), fresh });
  const peer = {
    call: async (method: string, path: string) => {
      if (path === '/v1/invite-links') return { code: (await issueInvites(h.t.db, 1, 'link'))[0] };
      if (path === '/v1/contacts') return { contacts: [{ id: 'contact', alias: DELETED_USER_NAME }] };
      if (method === 'DELETE') return {};
      return { messages: [{ mine: true }, { mine: false }], contactName: DELETED_USER_NAME };
    },
  };
  const connect = async (o: { sub: string; invites: string[]; fresh?: boolean; onDrop?: () => void }) => {
    const session = await openSession({ ...o, api, signal: signal() });
    let deleted = false;
    return {
      session,
      close: () => undefined,
      call: async (method: string, path: string, body?: { pickleName?: string }) => {
        if (method === 'DELETE') {
          if (body!.pickleName !== '피클') throw new Error('pickle_name_mismatch');
          // worker 가 지운 뒤처럼 신원을 없앤다.
          await h.t.db.delete(authIdentities).where(eq(authIdentities.userId, session.user.id));
          deleted = true;
          o.onDrop?.();
          return {};
        }
        if (deleted) throw new Error(path === '/v1/auth/refresh' ? 'account_deleted' : `${path}: 401 `);
        return { contacts: [], messages: [] };
      },
    };
  };
  await deletionCheck({ api, sub, peer, signal: signal(), befriend: async () => 'contact', talk: async () => 'errand', connect });
}

/** check.mjs 처럼 전체를 한 번: 첫 사용자가 새 사용자인지 묻고, 사용자마다 함께 로그인한다. 로그인 시작 횟수를 낸다. */
async function run(prefix: string, invites: string[]) {
  h.clock.now += 11 * 60_000;
  starts = 0;
  const users: string[] = usersFor({ live: true, fps: false });
  const fresh = (await signIn({ api, sub: `${prefix}-${users[0]}`, signal: signal() })).error === 'invite_required';
  const tag = randomBytes(4).toString('hex');
  await Promise.all([
    ...users.map((name) => {
      const o = { api, sub: `${prefix}-${name}`, invites, signal: signal(), fresh };
      return name === 'transfer' ? transferCheck(o) : openSession(o);
    }),
    deletion(`${prefix}-del-${tag}`, `${prefix}-del-peer-${tag}`, invites, true),
  ]);
  return starts;
}

describe('staging/check.mjs 의 로그인 시작', () => {
  // 전체 실행 한 번이 1초 남짓이라 실행마다 시험을 나눈다(한 시험에 셋이면 부하에서 5초를 넘는다). 아래 둘은 앞 실행의 사용자에 이어 돈다.
  const users: string[] = usersFor({ live: true, fps: false });
  it('처음 실행은 45번을 넘지 않는다', async () => {
    // 처음 실행: 사용자 수 + 삭제 항목의 남는 계정 하나.
    const invites = await issueInvites(h.t.db, users.length + 1, 'test');
    expect(await run('first', invites)).toBeLessThanOrEqual(45);
    expect(invites).toEqual([]);
  });

  it('되풀이 실행은 45번을 넘지 않는다', async () => {
    const one = await issueInvites(h.t.db, 1, 'test');
    expect(await run('first', one)).toBeLessThanOrEqual(45);
    expect(one).toEqual([]);
  });

  it('첫 사용자만 빼고 있으면 새로 낸 코드 둘로 되고, 있던 사용자에게 낸 코드는 남는다', async () => {
    // 첫 사용자만 빼고 다 있다(STAGING_ONLY 로 먼저 돌린 뒤처럼): 새 사용자 둘의 코드로 된다.
    await h.t.db.delete(authIdentities).where(eq(authIdentities.subject, `first-${users[0]}`));
    const two = await issueInvites(h.t.db, 2, 'test');
    expect(await run('first', two)).toBeLessThanOrEqual(45);
    expect(two).toEqual([]);
  });

  it('STAGING_ONLY 는 적은 번호의 사용자만 쓰고, 마지막 줄에 전체가 아님을 남기며, 맞는 항목이 없으면 실패다', () => {
    const only = onlyOf('7,18');
    expect(usersFor({ wants: (n: number) => only.has(n), live: true, fps: false })).toEqual(['takeover']);
    expect(onlyOf('')).toBeNull();

    const end = (value: string, ran: number[]) => lastLine({ only: onlyOf(value), value, ran: new Set(ran), failed: false, seconds: '1.0' });
    expect(end('', [1])).toEqual({ failed: false, line: '됨: 모두 1.0초' });
    expect(end('7,18', [18, 7])).toEqual({ failed: false, line: '됨: 7,18번만 1.0초 — 전체를 돌리지 않았다(STAGING_ONLY=7,18)' });
    expect(end('7,99', [7]).line).toContain('안 돈 번호 99');
    expect(end('99', [])).toEqual({ failed: true, line: '안 됨: 맞는 항목이 없다 — 전체를 돌리지 않았다(STAGING_ONLY=99)' });
  });
});
