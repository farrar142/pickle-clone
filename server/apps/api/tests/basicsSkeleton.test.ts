import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadFeedbackEmail } from '../src/config.js';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

/** 명세 16 의 아직 만들지 않은 길. 단위를 만들 때 자기 묶음을 지운다. */
const UNBUILT = [
  // B
  'GET /v1/tasks',
  'GET /v1/tasks/x',
  'POST /v1/tasks/x/cancel',
  'GET /v1/history',

  // C
  'PATCH /v1/me',

  // D
  'DELETE /v1/me',

  // E
  'GET /v1/contacts/defaults',
  'PUT /v1/contacts/defaults',

  // F
  'GET /v1/groups',
  'POST /v1/groups',
  'PATCH /v1/groups/x',
  'DELETE /v1/groups/x',
  'GET /v1/conversations',

  // H
  'POST /v1/reports',
];

let h: Harness;
let s: Session;
beforeAll(async () => {
  h = await createHarness({ feedbackEmail: 'feedback@example.com' });
  s = await newSession(h);
});
afterAll(async () => {
  await h.close();
});

describe('명세 16 뼈대', () => {
  it('아직 만들지 않은 API 는 404 다', async () => {
    for (const route of UNBUILT) {
      const [method, url] = route.split(' ') as ['GET', string];
      const r = await h.app.inject({ method, url, headers: bearer(s) });
      expect(r.statusCode, route).toBe(404);
    }
  });

  it('의견 받는 주소가 틀리면 값 없이 키 이름만 경고한다', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(loadFeedbackEmail({ FEEDBACK_EMAIL: 'not-an-address' })).toBeNull();
    expect(warn.mock.calls.flat().join(' ')).toContain('FEEDBACK_EMAIL');
    expect(warn.mock.calls.flat().join(' ')).not.toContain('not-an-address');
    warn.mockRestore();
  });

  it('의견 받는 주소를 앱에 준다', async () => {
    const r = await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) });
    expect(r.json().feedbackEmail).toBe('feedback@example.com');
  });
});
