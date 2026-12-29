import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';
import { TestWs } from './wsClient.js';

/** 명세 15 의 아직 만들지 않은 길. 단위를 만들 때 자기 묶음을 지운다. */
const UNBUILT = [
  // A1
  'GET /v1/attachments/policy',
  'POST /v1/attachments',
  'PUT /v1/attachments/x/thumbnail',
  'GET /v1/attachments/x/thumbnail',
  'DELETE /v1/artifacts/x',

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

  it('첨부가 든 말은 글만 보내지 않고 거절한다', async () => {
    await h.app.listen({ host: '127.0.0.1', port: 0 });
    const addr = h.app.server.address();
    const c = await TestWs.connect(`ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/v1/ws`, s.accessToken);
    await c.waitForFrame('hello');
    c.send('message.send', { clientId: randomUUID(), text: '이거 봐', attachments: ['x'] });
    expect((await c.waitClosed()).code).toBe(1008);
  });
});
