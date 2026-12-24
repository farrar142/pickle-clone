import { createHash } from 'node:crypto';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserSession } from '../src/browser.js';
import { findChromium, launchChromium, type RunningChromium } from './chromium.js';

const exe = findChromium();

/** 진짜 Chromium 앞의 중계기. 첫 WebSocket 은 이어 주기만 하고 아무 답도 하지 않는다. */
describe.skipIf(!exe)('CDP 붙기가 답 없이 멈추면', () => {
  let chrome: RunningChromium;
  let url: string;
  let upgrades = 0;
  const sockets = new Set<Socket>();
  const proxy = createServer((client) => {
    sockets.add(client);
    client.on('error', () => {});
    client.once('data', (head) => {
      const key = /sec-websocket-key: *(\S+)/i.exec(head.toString())?.[1];
      if (key && ++upgrades === 1) {
        const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
        client.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        client.on('data', () => {});
        return;
      }
      const upstream = connect(Number(new URL(chrome.cdpUrl).port), '127.0.0.1', () => upstream.write(head));
      sockets.add(upstream);
      upstream.on('error', () => client.destroy());
      client.pipe(upstream).pipe(client);
    });
  });

  beforeAll(async () => {
    chrome = await launchChromium(exe!);
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    for (const s of sockets) s.destroy();
    proxy.close();
    await chrome.stop();
  });

  it('한 번의 한도가 지나면 새로 이어 붙는다', async () => {
    const session = await BrowserSession.connect(url, { connectAttemptMs: 1_000, navigationTimeoutMs: 10_000 });
    try {
      expect(upgrades).toBe(2);
      expect((await session.info()).url).toBe('about:blank');
    } finally {
      await session.close();
    }
  });
});
