#!/usr/bin/env node
// 리뷰용: 스테이징 계정 하나를 진짜 모델로 바꾼다(docs/dev-llm.md). 빌드 없이 돈다.
//   STAGING_URL=<api 주소> node scripts/staging/real-model.mjs <사용자 이름> haiku|sonnet|off
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { signIn } from './signIn.mjs';

/** 로그인한 계정의 모델을 바꾼다. `call(method, path, body)` 는 그 계정의 api 호출이다(say.mjs 도 쓴다). */
export const setRealModel = (call, model) => call('PUT', '/__dev/real-model', { model });

async function main() {
  const die = (message) => {
    console.error(message);
    process.exit(1);
  };
  const api = (process.env.STAGING_URL ?? '').replace(/\/+$/, '');
  const [sub, model] = process.argv.slice(2);
  if (!api || !sub || !['haiku', 'sonnet', 'off'].includes(model)) die('쓰는 법: STAGING_URL=<api 주소> node scripts/staging/real-model.mjs <사용자 이름> haiku|sonnet|off');

  const signal = AbortSignal.timeout(20_000);
  const call = async (method, path, body, token) => {
    const res = await fetch(`${api}${path}`, {
      method,
      signal,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    if (!res.ok) die(`${path}: ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res.json();
  };

  const login = await signIn({ api, sub, signal });
  if (!login.ticket) die(login.error === 'invite_required' ? '아직 가입하지 않은 사용자다. 앱에서 먼저 가입한다.' : `로그인 실패: ${login.error}`);
  const session = await call('POST', '/v1/auth/ticket/redeem', { ticket: login.ticket, appVerifier: login.verifier, device: { id: randomUUID(), model: 'staging-real-model', appVersion: '0' } });
  const state = await setRealModel((method, path, payload) => call(method, path, payload, session.accessToken), model);
  console.log(state.model === 'off' ? `${sub}: 가짜 모델` : `${sub}: ${state.model} (${new Date(state.until).toLocaleString('ko-KR')} 까지)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main();
