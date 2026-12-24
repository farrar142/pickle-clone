// 등록 창(명세 08 §5): 서버 주소를 묻고 코드를 띄워 앱의 승인을 기다린다.
import { setTimeout as sleep } from 'node:timers/promises';
import { PairingError, startPairing, type Pairing } from '@pickle/pc-protocol/agent';
import { serverUrl, type Config } from './config.js';
import { qrLines } from './qr.js';

const POLL_MS = 2000;

export interface Terminal {
  print(line: string): void;
  ask(question: string, signal?: AbortSignal): Promise<string>;
}

export interface RegisterOptions {
  version: string;
  server?: string;
  /** 서버가 코드를 받은 주소. 다음에는 묻지 않게 적어 둔다. */
  remember?: (server: string) => void;
  now?: () => number;
  wait?: (ms: number) => Promise<unknown>;
  start?: typeof startPairing;
}

export async function register(terminal: Terminal, o: RegisterOptions): Promise<Config> {
  const now = o.now ?? Date.now;
  const wait = o.wait ?? sleep;
  let baseUrl = o.server ? serverUrl(o.server) : null;
  while (!baseUrl) baseUrl = serverUrl(await terminal.ask('서버 주소: '));

  const start = o.start ?? startPairing;
  for (;;) {
    let pairing: Pairing;
    try {
      pairing = await start({ baseUrl, version: o.version, now });
    } catch (e) {
      // 주소가 틀렸거나 바뀌었으면 다시 묻는다.
      terminal.print((e as Error).message);
      baseUrl = null;
      while (!baseUrl) baseUrl = serverUrl(await terminal.ask('서버 주소: '));
      continue;
    }
    o.remember?.(baseUrl);
    terminal.print('');
    qrLines(pairing.code).forEach((line) => terminal.print(line));
    terminal.print(`앱의 「PC 추가」에 넣을 코드  ${pairing.code.match(/.{4}/g)!.join('-')}`);
    terminal.print('');
    while (now() < pairing.expiresAt) {
      await wait(POLL_MS);
      try {
        const registration = await pairing.poll();
        if (registration) return registration;
      } catch (e) {
        // 연결이 잠깐 끊긴 것은 다시 묻는다. 증명이 틀린 것은 끝낸다.
        if (e instanceof PairingError && /^bad_/.test(e.code)) throw e;
        if (e instanceof PairingError && now() >= pairing.expiresAt) break;
      }
    }
    await terminal.ask('코드가 만료됐어요. Enter 를 누르면 새 코드를 만들어요. ');
  }
}
