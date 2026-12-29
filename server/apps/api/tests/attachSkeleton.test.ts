import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

/** 명세 15 의 아직 만들지 않은 길. 단위를 만들 때 자기 묶음을 지운다. */
const UNBUILT = [
  // D
  'POST /v1/dictation/session',
  'POST /v1/dictation',

  // P1
  'GET /v1/phonebook',
  'GET /v1/phonebook/entries?ids=x',
  'POST /v1/phonebook/syncs',
  'PUT /v1/phonebook/syncs/x/chunks/0',
  'POST /v1/phonebook/syncs/x/end',
  'DELETE /v1/phonebook?deviceId=x',
  'POST /v1/phonebook/entries',
  'PATCH /v1/phonebook/entries/x',
  'DELETE /v1/phonebook/entries/x',

  // C
  'POST /v1/device-requests/x',

  // C2
  'PUT /v1/devices/x/calendar',
  'DELETE /v1/devices/x/calendar',
];

let h: Harness;
let s: Session;
beforeAll(async () => {
  h = await createHarness();
  s = await newSession(h);
});
afterAll(async () => {
  await h.close();
});

describe('아직 만들지 않은 기능', () => {
  it('API 는 404 다', async () => {
    for (const route of UNBUILT) {
      const [method, url] = route.split(' ') as ['GET', string];
      const r = await h.app.inject({ method, url, headers: bearer(s) });
      expect(r.statusCode, route).toBe(404);
    }
  });

});
