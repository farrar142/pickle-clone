import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserSession } from '../src/browser.js';
import { PageStalledError } from '../src/errors.js';
import { ComputerTools } from '../src/tools.js';
import { findChromium, launchChromium, type RunningChromium } from './chromium.js';

const exe = findChromium();

describe.skipIf(!exe)('값을 가리려고 페이지에 묻는 호출의 한도(#337)', () => {
  let server: Server;
  let chrome: RunningChromium;
  let session: BrowserSession;

  beforeAll(async () => {
    // `/next` 는 답하지 않는다: 그리로 가는 중인 화면에 묻는 호출은 돌아오지 않는다.
    server = createServer((req, res) => {
      if (req.url === '/next') return;
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end('<!doctype html><meta charset="utf-8"><title>로그인</title><input type="password" value="hunter2-secret">');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    chrome = await launchChromium(exe!);
    session = await BrowserSession.connect(chrome.cdpUrl, { askTimeoutMs: 200 });
  });
  afterAll(async () => {
    await session?.close();
    await chrome?.stop();
    server?.closeAllConnections();
    server?.close();
  });

  it('두 번 묻고도 답이 없으면 글을 내보내지 않고 어느 호출인지 알리며 던진다', async () => {
    const tools = new ComputerTools({
      taskId: 't',
      browser: session,
      fs: { exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }), writeFile: async () => {}, readFile: async () => new Uint8Array() },
      outputs: { put: async () => 'ref' },
    });
    await session.open(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    const asked = new Promise<void>((r) => server.on('request', (req) => void (req.url === '/next' && r())));
    const page = (session as unknown as { page: { evaluate(fn: string): Promise<unknown> } }).page;
    await page.evaluate('setTimeout(() => (location.href = "/next"))');
    await asked;
    await expect(tools.execute('browser_read', {}, { seq: 1 })).rejects.toEqual(new PageStalledError('password_fields'));
  });
});
