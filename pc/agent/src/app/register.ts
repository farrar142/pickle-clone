// 등록 창(명세 08 §5): 서버 주소를 묻고 코드를 띄워 앱의 승인을 기다린다.
import { setTimeout as sleep } from 'node:timers/promises';
import { PairingError, startPairing, type Pairing } from '@pickle/pc-protocol/agent';
import { serverUrl, type Config } from './config.js';
import { pinServer, probeCertificate, showFingerprint } from './pin.js';

const POLL_MS = 2000;

export interface Terminal {
  print(line: string): void;
  ask(question: string): Promise<string>;
}

export interface RegisterOptions {
  version: string;
  server?: string;
  now?: () => number;
  wait?: (ms: number) => Promise<unknown>;
  probe?: typeof probeCertificate;
  pin?: typeof pinServer;
  start?: typeof startPairing;
}

export async function register(terminal: Terminal, o: RegisterOptions): Promise<Config> {
  const now = o.now ?? Date.now;
  const wait = o.wait ?? sleep;
  let baseUrl = o.server ? serverUrl(o.server) : null;
  while (!baseUrl) baseUrl = serverUrl(await terminal.ask('서버 주소: '));

  const fingerprint = await (o.probe ?? probeCertificate)(baseUrl);
  if (fingerprint) {
    terminal.print(`인증서 지문  ${showFingerprint(fingerprint)}`);
    const answer = await terminal.ask('서버의 `logs setup` 에 나온 지문과 같나요? (y/n) ');
    if (answer.trim().toLowerCase() !== 'y') throw new Error('지문이 달라 등록하지 않았어요.');
    (o.pin ?? pinServer)(fingerprint);
  }

  const start = o.start ?? startPairing;
  for (;;) {
    const pairing: Pairing = await start({ baseUrl, version: o.version, now });
    terminal.print('');
    terminal.print(`앱의 「PC 추가」에 넣을 코드  ${pairing.code.match(/.{4}/g)!.join('-')}`);
    terminal.print('');
    while (now() < pairing.expiresAt) {
      await wait(POLL_MS);
      try {
        const registration = await pairing.poll();
        if (registration) return { ...registration, ...(fingerprint ? { pin: fingerprint } : {}) };
      } catch (e) {
        // 연결이 잠깐 끊긴 것은 다시 묻는다. 증명이 틀린 것은 끝낸다.
        if (e instanceof PairingError && /^bad_/.test(e.code)) throw e;
        if (e instanceof PairingError && now() >= pairing.expiresAt) break;
      }
    }
    await terminal.ask('코드가 만료됐어요. Enter 를 누르면 새 코드를 만들어요. ');
  }
}
