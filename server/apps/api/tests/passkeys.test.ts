import { createHash, generateKeyPairSync, randomBytes, randomInt, randomUUID, sign } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { passkeys, sessions } from '@pickle/db';
import { loadConfig } from '../src/config.js';
import { bearer, createHarness, newSession, TEST_ENV, type Harness } from './helpers.js';

const ORIGIN = 'android:apk-key-hash:test';
const config = loadConfig({ ...TEST_ENV, PASSKEY_ORIGINS: ORIGIN });
let h: Harness;
/** 패스키를 설정하지 않은 서버. */
let off: Harness;

beforeAll(async () => {
  [h, off] = await Promise.all([createHarness({ passkey: config.passkey }), createHarness()]);
});
afterAll(async () => {
  await Promise.all([h.close(), off.close()]);
});

const ip = () => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
const post = (url: string, payload: unknown, headers: Record<string, string> = {}) => h.app.inject({ method: 'POST', url, payload: payload as object, headers, remoteAddress: ip() });
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest();

const cborHead = (major: number, n: number) => (n < 24 ? Buffer.from([(major << 5) | n]) : n < 256 ? Buffer.from([(major << 5) | 24, n]) : Buffer.from([(major << 5) | 25, n >> 8, n & 255]));
function cbor(v: number | string | Buffer | Map<number | string, unknown>): Buffer {
  if (typeof v === 'number') return v >= 0 ? cborHead(0, v) : cborHead(1, -1 - v);
  if (typeof v === 'string') return Buffer.concat([cborHead(3, Buffer.byteLength(v)), Buffer.from(v)]);
  if (Buffer.isBuffer(v)) return Buffer.concat([cborHead(2, v.length), v]);
  return Buffer.concat([cborHead(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x as Buffer)])]);
}

/** 휴대폰의 패스키 자리를 하는 가짜. `verified` 는 기기 잠금 확인을 거쳤는지다. */
function authenticator() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  const credentialId = randomBytes(16);
  const id = credentialId.toString('base64url');
  let counter = 0;
  const clientData = (type: string, challenge: string, origin: string) => Buffer.from(JSON.stringify({ type, challenge, origin }));
  const authData = (flags: number, rest: Buffer = Buffer.alloc(0)) => {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(++counter);
    return Buffer.concat([sha(config.passkey!.rpId), Buffer.from([flags]), count, rest]);
  };
  const response = (body: Record<string, Buffer>) => ({
    id, rawId: id, type: 'public-key', clientExtensionResults: {},
    response: Object.fromEntries(Object.entries(body).map(([k, v]) => [k, v.toString('base64url')])),
  });
  return {
    register(challenge: string) {
      const key = cbor(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, 'base64url')], [-3, Buffer.from(jwk.y!, 'base64url')]]));
      const length = Buffer.from([0, credentialId.length]);
      const data = authData(0x45, Buffer.concat([Buffer.alloc(16), length, credentialId, key]));
      const attestationObject = cbor(new Map<string, unknown>([['fmt', 'none'], ['attStmt', new Map()], ['authData', data]]));
      return response({ clientDataJSON: clientData('webauthn.create', challenge, ORIGIN), attestationObject });
    },
    login(challenge: string, o: { verified?: boolean; origin?: string } = {}) {
      const data = authData(o.verified === false ? 0x01 : 0x05);
      const client = clientData('webauthn.get', challenge, o.origin ?? ORIGIN);
      return response({ clientDataJSON: client, authenticatorData: data, signature: sign('sha256', Buffer.concat([data, sha(client)]), privateKey) });
    },
  };
}

async function register(session: { accessToken: string }, key = authenticator()) {
  const options = (await post('/v1/passkeys/options', {}, bearer(session))).json();
  const res = await post('/v1/passkeys', { name: 'Pixel', response: key.register(options.challenge) }, bearer(session));
  expect(res.statusCode).toBe(200);
  return { key, id: res.json().id as string };
}
const options = async () => (await post('/v1/auth/passkey/options', {})).json() as { flowId: string; options: { challenge: string } };
const device = () => ({ id: randomUUID(), model: 'Pixel', appVersion: '1.0' });

describe('패스키', () => {
  it('저장하기 직전에 끝난 세션으로는 패스키를 더하지 않는다', async () => {
    const session = await newSession(h);
    const key = authenticator();
    const { challenge } = (await post('/v1/passkeys/options', {}, bearer(session))).json();
    const real = h.redis.getdel.bind(h.redis);
    const spy = vi.spyOn(h.redis, 'getdel').mockImplementation((async (k: string) => {
      await h.t.db.update(sessions).set({ revokedAt: new Date(h.clock.now) }).where(eq(sessions.userId, session.user.id));
      return real(k);
    }) as never);
    const res = await post('/v1/passkeys', { name: 'Pixel', response: key.register(challenge) }, bearer(session));
    spy.mockRestore();
    expect(res.statusCode).toBe(401);
    expect(await h.t.db.select().from(passkeys).where(eq(passkeys.userId, session.user.id))).toEqual([]);
  });

  it('등록한 패스키로 새 기기에서 로그인하고, 지우면 못 한다', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/v1/auth/methods' })).json().passkey).toBe(true);
    const session = await newSession(h);
    const { key, id } = await register(session);
    expect((await h.app.inject({ method: 'GET', url: '/v1/mfa', headers: bearer(session) })).json().passkeys).toMatchObject([{ id, name: 'Pixel' }]);

    const flow = await options();
    const done = await post('/v1/auth/passkey/login', { flowId: flow.flowId, device: device(), response: key.login(flow.options.challenge) });
    expect(done.json().user.id).toBe(session.user.id);
    expect((await post('/v1/auth/refresh', { refreshToken: done.json().refreshToken })).statusCode).toBe(200);
    // challenge 는 한 번만 쓴다.
    expect((await post('/v1/auth/passkey/login', { flowId: flow.flowId, device: device(), response: key.login(flow.options.challenge) })).statusCode).toBe(400);

    expect((await h.app.inject({ method: 'DELETE', url: `/v1/passkeys/${id}`, headers: bearer(session) })).statusCode).toBe(204);
    const gone = await options();
    expect((await post('/v1/auth/passkey/login', { flowId: gone.flowId, device: device(), response: key.login(gone.options.challenge) })).statusCode).toBe(400);
  });

  it('기기 잠금 확인이 없거나 다른 앱의 것이면 받지 않는다', async () => {
    const { key } = await register(await newSession(h));
    for (const o of [{ verified: false }, { origin: 'https://other.test' }]) {
      const flow = await options();
      const res = await post('/v1/auth/passkey/login', { flowId: flow.flowId, device: device(), response: key.login(flow.options.challenge, o) });
      expect([res.statusCode, res.json().error.code]).toEqual([400, 'passkey_failed']);
    }
  });

  it('설정하지 않은 서버에는 길이 없다', async () => {
    expect((await off.app.inject({ method: 'GET', url: '/v1/auth/methods' })).json()).not.toHaveProperty('passkey');
    expect((await off.app.inject({ method: 'POST', url: '/v1/auth/passkey/options' })).statusCode).toBe(404);
  });
});
