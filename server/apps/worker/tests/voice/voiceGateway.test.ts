import { transcriber } from '../../src/voice/transcriber.js';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { GatewayStt, GatewayTts } from '../../src/voice/gateway.js';
import { loadSileroVad, VAD_WINDOW } from '../../src/voice/vad.js';

let server: Server;
let url: string;
const requests: Array<{ voice?: string; session: string; text: string }> = [];
const received: number[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const json = JSON.parse(body) as (typeof requests)[number];
      requests.push(json);
      if (json.voice === 'unknown') return void res.writeHead(400).end();
      res.writeHead(200);
      // 표본이 조각 경계에서 갈려도 이어진다.
      res.write(Uint8Array.of(1, 0, 2));
      res.end(Uint8Array.of(0, 255, 255));
    });
  });
  const wss = new WebSocketServer({ server, verifyClient: ({ req }: { req: { headers: Record<string, unknown> } }) => req.headers.authorization === 'Bearer t' });
  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'ready' }));
    let bytes = 0;
    ws.on('message', (data: Buffer, binary) => {
      if (binary) return void (bytes += data.length);
      received.push(bytes);
      // 3200바이트(0.1초) 말은 소음으로 답한다. 그 밖의 final 은 옛 게이트웨이처럼 `noSpeech` 가 없다.
      ws.send(JSON.stringify(bytes === 3200 ? { type: 'final', text: '', noSpeech: true } : { type: 'final', text: '안녕' }));
      bytes = 0;
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});

describe('게이트웨이 어댑터', () => {
  it('소리를 보내고 end 마다 final 하나를 받는다', async () => {
    const stt = await new GatewayStt({ url, token: 't', session: 'c1' }).open('ko');
    const final = new Promise<string>((resolve) => stt.onFinal(resolve));
    stt.push(new Int16Array(40_000));
    stt.end();
    await expect(final).resolves.toBe('안녕');
    expect(received).toEqual([80_000]);
    stt.close();
  });

  it('말이 아니어서 버린 것은 null, 칸이 없으면 글 그대로다', async () => {
    const stt = new GatewayStt({ url, token: 't', session: 'c1' }).open('ko');
    const transcribe = transcriber(stt, { now: () => 0, after: () => () => {} });
    await expect(transcribe(new Int16Array(1600))).resolves.toBeNull();
    await expect(transcribe(new Int16Array(3200))).resolves.toBe('안녕');
    (await stt).close();
  });

  it('토큰이 틀리면 열지 못한다', async () => {
    await expect(new GatewayStt({ url, token: 'x', session: 'c1' }).open('ko')).rejects.toThrow();
  });

  it('PCM 흐름을 표본으로 내고, 모르는 목소리면 기본 목소리로 다시 부른다', async () => {
    const out: number[] = [];
    for await (const f of new GatewayTts({ url, token: 't', session: 'c1' }).synth('안녕', 'unknown', new AbortController().signal)) out.push(...f);
    expect(out).toEqual([1, 2, -1]);
    expect(requests.map((r) => r.voice)).toEqual(['unknown', undefined]);
    expect(requests[1]).toEqual({ session: 'c1', text: '안녕' });
  });
});

describe('Silero VAD', () => {
  it('무음은 말소리가 아니다', async () => {
    const detect = (await loadSileroVad())();
    for (let i = 0; i < 3; i++) expect(await detect(new Float32Array(VAD_WINDOW))).toBeLessThan(0.1);
  });
});
