// 보관함 키 옮기기: 같은 계정의 두 세션으로 만들기 → 선점 → 올리기 → 내려받기. 서버는 봉인한 값을 풀지 않아 임의의 값을 보낸다.
import { randomBytes } from 'node:crypto';
import { keyProofBytes } from '../../server/packages/vault/dist/bind.js';
import { deviceKeys, signed } from '../../server/packages/vault/dist/testing/index.js';
import { openSession } from './signIn.mjs';

export async function transferCheck({ api, sub, invites, fresh, signal: outer }) {
  const signal = AbortSignal.any([outer, AbortSignal.timeout(5000)]);
  async function call(token, method, path, body, expected = [200, 204]) {
    const res = await fetch(`${api}${path}`, {
      method,
      signal,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    if (!expected.includes(res.status)) throw new Error(`${method} ${path.replace(/transfers\/[^/]+/, 'transfers/…')}: ${res.status}`);
    return res.ok && text ? JSON.parse(text) : {};
  }

  const session = (first) => openSession({ api, sub, signal, invites, fresh: first });

  const holder = await session(fresh);
  const keys = deviceKeys(randomBytes(32));
  const pk = { signPk: keys.signPk.toString('base64url'), logPk: keys.logPk.toString('base64url') };
  const { challenge } = await call(holder.accessToken, 'POST', '/v1/vault/key/challenge', {});
  const proof = signed(keys, '', keyProofBytes({ userId: holder.user.id, challenge, ...pk })).sig;
  const { keyId } = await call(holder.accessToken, 'POST', '/v1/vault/key', { ...pk, challenge, proof });

  const taker = await session();
  const { requestId } = await call(taker.accessToken, 'POST', '/v1/vault/transfers', { model: 'staging-check' });
  const path = `/v1/vault/transfers/${requestId}`;
  await call(holder.accessToken, 'POST', `${path}/claim`);
  const sealed = { keyId, enc: randomBytes(32).toString('base64url'), ct: randomBytes(48).toString('base64url') };
  await call(holder.accessToken, 'PUT', `${path}/sealed`, sealed);
  const got = await call(taker.accessToken, 'GET', `${path}/sealed`);
  if (got.enc !== sealed.enc || got.ct !== sealed.ct) throw new Error('받은 값이 올린 값과 다르다');
  await call(taker.accessToken, 'GET', `${path}/sealed`, undefined, [404]);
}
