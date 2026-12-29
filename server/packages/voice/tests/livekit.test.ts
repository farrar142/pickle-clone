import { describe, expect, it } from 'vitest';
import { HttpVoiceGateway } from '../src/gateway.js';
import { LiveKitRooms } from '../src/livekitRooms.js';

describe('LiveKit 방 토큰', () => {
  it('그 방에만, 마이크만, 데이터는 못 보낸다', async () => {
    const rooms = new LiveKitRooms({ url: 'ws://livekit:7880', apiKey: 'key', apiSecret: 'secret-secret-secret-secret-secret' });
    const jwt = await rooms.token('room-1', 'user:1');
    const claims = JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString()) as { sub: string; iss: string; video: object };
    expect(claims).toMatchObject({ sub: 'user:1', iss: 'key' });
    expect(claims.video).toEqual({ roomJoin: true, room: 'room-1', canPublish: true, canPublishSources: ['microphone'], canSubscribe: true, canPublishData: false });
  });
});

describe('음성 게이트웨이 상태·올리기', () => {
  it('토큰을 싣고, 인식 모델 상태를 읽고, 실패 응답은 던진다', async () => {
    const seen: Array<{ url: string; auth: string | undefined; body: unknown }> = [];
    let status = 200;
    const fake = (async (url: string, init: RequestInit) => {
      seen.push({ url, auth: (init.headers as Record<string, string>).authorization, body: init.body });
      return new Response(JSON.stringify({ models: { stt: 'loaded', tts: 'unloaded' }, sessions: 1, maxSessions: 4 }), { status });
    }) as typeof fetch;
    const gateway = new HttpVoiceGateway({ url: 'http://voice', token: 't' }, 1000, fake);
    expect(await gateway.health()).toEqual({ loaded: true, sessions: 1, maxSessions: 4 });
    await gateway.load({ tts: false });
    expect(seen).toEqual([
      { url: 'http://voice/v1/health', auth: 'Bearer t', body: undefined },
      { url: 'http://voice/v1/load', auth: 'Bearer t', body: '{"tts":false}' },
    ]);
    status = 429;
    await expect(gateway.load({ tts: true })).rejects.toThrow('429');
  });
});
