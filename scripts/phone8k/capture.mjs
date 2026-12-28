// 가짜 상대에게 걸어, voice 가 STT 에 보내는 것과 같은 16kHz PCM 을 파일로 남긴다(명세 14 §18.3). run.sh 가 돌린다.
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createLiveKitTransport } from '../../server/apps/worker/dist/voice/livekit.js';
import { createSipLines } from '../../server/apps/worker/dist/voice/sipLine.js';

const work = process.env.PHONE8K_WORK;
const { seconds } = JSON.parse(readFileSync(`${work}/layout.json`, 'utf8'));
const url = `ws://127.0.0.1:${process.env.PHONE8K_PORT}`;
const livekit = { url, publicUrl: url, apiKey: process.env.LIVEKIT_API_KEY, apiSecret: process.env.LIVEKIT_API_SECRET };
const sip = { carrier: 'fake', host: 'fake-carrier', port: 5061, username: 'pickle', password: 'fake-secret', number: '07000000000' };

const transport = createLiveKitTransport(livekit);
const name = `phone8k-${randomUUID()}`;
await transport.createRoom(name);
const room = await transport.join(name, 'agent');
const chunks = [];
room.onAudio((pcm) => chunks.push(pcm));
const left = new Promise((done) => room.onParticipant((_, here) => !here && done()));
const line = createSipLines(livekit, sip).line(room);
const result = await line.dial(
  { phoneCallId: randomUUID(), userId: randomUUID(), callId: name, room: name, number: '0200000009', ringSeconds: 30, maxSeconds: Math.ceil(seconds) + 60 },
  new AbortController().signal,
);
if (result.kind !== 'answered') throw new Error(`dial ${JSON.stringify(result)}`);
// 가짜 상대가 다 틀고 끊는다.
await left;
writeFileSync(`${work}/received.pcm`, Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))));
console.log(`받음 ${(chunks.reduce((n, c) => n + c.length, 0) / 16000).toFixed(0)}초 / 보냄 ${seconds.toFixed(0)}초`);
await room.leave();
await transport.deleteRoom(name).catch(() => {});
process.exit(0);
