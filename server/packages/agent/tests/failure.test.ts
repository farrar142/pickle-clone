import { generateText } from 'ai';
import { describe, expect, it } from 'vitest';
import { checkLlmConfig, createModelRouter, describeFailure, loadLlmConfig, logErrorKind, logFailure } from '../src/index.js';

const ENV = {
  PICKLE_AUTH_ISSUER: 'https://fake-idp.test',
  AI_IDENTITY_CLIENT_ID: 'cid',
  AI_IDENTITY_CLIENT_SECRET: 'super-secret',
  AI_FEDERATION_RULE_ID: 'fdrl_1',
  AI_ORGANIZATION_ID: 'org-1',
};
const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const fail = async (env: Record<string, string>, fetch: typeof globalThis.fetch) => {
  try {
    await generateText({ model: createModelRouter(loadLlmConfig(env), { fetch }).model('main'), prompt: 'hi', maxRetries: 0 });
  } catch (e) {
    return e;
  }
  throw new Error('실패해야 한다');
};

describe('실패 로그', () => {
  it('신원 발급자가 400 이면 단계 token_exchange·상태·요청 호스트가 한 줄에 남고 비밀은 없다', async () => {
    const e = await fail({ ...ENV, AI_IDENTITY_TOKEN_URL: 'https://real-idp.test/oauth/token' }, (async () => json(400, { error: 'invalid_client', error_description: '모르는 client' })) as typeof fetch);
    const lines: string[] = [];
    logFailure('turn_failed', { userId: 'u1' }, e, (l) => lines.push(l));
    expect(lines).toHaveLength(1);
    const o = JSON.parse(lines[0]!);
    expect(o).toMatchObject({ event: 'turn_failed', userId: 'u1', stage: 'token_exchange', status: 400, host: 'real-idp.test', errorType: 'invalid_client', errorMessage: '모르는 client' });
    expect(lines[0]).not.toContain('super-secret');
    expect(lines[0]).not.toContain('/oauth/token'); // 경로는 남기지 않는다
  });

  it('Anthropic 교환이 거부되면 type·message·요청 id 를 남긴다', async () => {
    const e = await fail(ENV, (async (url: RequestInfo | URL) =>
      String(url).includes('fake-idp') ? json(200, { access_token: 'a.b.c', token_type: 'Bearer' }) : json(403, { type: 'error', error: { type: 'permission_error', message: 'rule 없음' } }, { 'request-id': 'req_123' })) as typeof fetch);
    expect(describeFailure(e)).toMatchObject({ stage: 'token_exchange', status: 403, host: 'api.anthropic.com', errorType: 'permission_error', errorMessage: 'rule 없음', requestId: 'req_123' });
  });

  it('모델 호출(messages)이 거부되면 Anthropic 오류 type·message·요청 id 를 남긴다', async () => {
    const e = await fail({ ANTHROPIC_API_KEY: 'sk-secret' }, (async () => json(429, { type: 'error', error: { type: 'rate_limit_error', message: '너무 많다' } }, { 'request-id': 'req_9' })) as typeof fetch);
    const info = describeFailure(e);
    expect(info).toMatchObject({ stage: 'messages', status: 429, errorType: 'rate_limit_error', errorMessage: '너무 많다', requestId: 'req_9' });
    expect(JSON.stringify(info)).not.toContain('sk-secret');
  });

  it('알 수 없는 오류는 internal', () => {
    expect(describeFailure(new Error('boom'))).toMatchObject({ stage: 'internal', errorMessage: 'boom' });
  });
});

describe('AI_IDENTITY_TOKEN_URL', () => {
  const urlOf = (env: Record<string, string>) => {
    const a = loadLlmConfig(env).auth;
    return a.kind === 'federation' ? a.federation.identityTokenUrl : a.kind;
  };
  it('있으면 그 주소, 비면 PICKLE_AUTH_ISSUER/token', () => {
    expect(urlOf({ ...ENV, AI_IDENTITY_TOKEN_URL: 'https://real-idp.test/t' })).toBe('https://real-idp.test/t');
    expect(urlOf(ENV)).toBe('https://fake-idp.test/token');
    expect(urlOf({ ...ENV, PICKLE_AUTH_ISSUER: '', AI_IDENTITY_TOKEN_URL: 'https://real-idp.test/t' })).toBe('https://real-idp.test/t');
  });
});

describe('설정 검사', () => {
  it('페더레이션 일부만 있으면 빠진 키 이름을 알린다(값은 없다)', () => {
    const c = checkLlmConfig({ AI_IDENTITY_CLIENT_ID: 'cid', AI_IDENTITY_CLIENT_SECRET: 'sec' });
    expect(c).toMatchObject({ ok: false, mode: 'none', missing: ['AI_FEDERATION_RULE_ID', 'AI_ORGANIZATION_ID', 'AI_IDENTITY_TOKEN_URL|PICKLE_AUTH_ISSUER'] });
    expect(JSON.stringify(c)).not.toContain('"sec"');
  });
  it('아무것도 없으면 ANTHROPIC_API_KEY 와 페더레이션 키가 빠졌다고 한다', () => {
    expect(checkLlmConfig({})).toMatchObject({ ok: false, missing: expect.arrayContaining(['ANTHROPIC_API_KEY', 'AI_IDENTITY_CLIENT_ID']) });
  });
  it('발급자 주소가 둘 다 없으면 그 이름을 알린다', () => {
    expect(checkLlmConfig({ ...ENV, PICKLE_AUTH_ISSUER: '' }).missing).toEqual(['AI_IDENTITY_TOKEN_URL|PICKLE_AUTH_ISSUER']);
  });
  it('AI_IDENTITY_RESOURCE 가 비어도 운영 기본값(https://api.anthropic.com)으로 쓴다', () => {
    const c = checkLlmConfig({ ...ENV, AI_IDENTITY_RESOURCE: '' });
    expect(c).toMatchObject({ ok: true, mode: 'federation', defaulted: { AI_IDENTITY_RESOURCE: 'https://api.anthropic.com' } });
  });
});

describe('종류와 코드만 남기는 로그', () => {
  it('예외 글과 그 안의 값은 남기지 않는다', () => {
    const lines: string[] = [];
    const cause = Object.assign(new Error('duplicate key'), { code: '23505' });
    logErrorKind('call_line_failed', { callId: 'c1' }, new Error('insert failed params: 010-1234-5678 예약해 주세요', { cause }), (line) => lines.push(line));
    expect(JSON.parse(lines[0]!)).toEqual({ level: 'error', event: 'call_line_failed', callId: 'c1', error: 'Error', code: '23505' });
  });
});
