import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserSession } from '../src/browser.js';
import { ComputerTools, PENDING_FRAMES_NOTE } from '../src/tools.js';
import { findChromium, launchChromium, type RunningChromium } from './chromium.js';

const exe = findChromium();
/** 프레임 하나를 기다리는 한도(제품은 2초). */
const WAIT = 600;

/**
 * `/shop?src=…` 는 그 주소의 iframe 하나를 둔 가게. `/slow` 는 문서를 먼저 받고 칸은 늦게 오는 결제 창,
 * `/never` 는 끝내 답하지 않는다.
 */
function site(): Server {
  return createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    if (u.pathname === '/never') return;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (u.pathname === '/slow') {
      res.write(`<!doctype html><meta charset="utf-8"><body>${' '.repeat(2048)}`);
      return void setTimeout(() => res.end('<label>카드 번호<input></label>'), 200);
    }
    const attrs = u.searchParams.get('attrs') ?? '';
    res.end(`<!doctype html><meta charset="utf-8"><title>결제</title><p>합계</p><iframe ${attrs} src="${u.searchParams.get('src')}"></iframe>`);
  });
}

describe.skipIf(!exe)('늦게 뜨는 안쪽 프레임(#337)', () => {
  let server: Server;
  let origin: string;
  let other: string;
  let chrome: RunningChromium;
  let session: BrowserSession;
  let tools: ComputerTools;

  beforeAll(async () => {
    server = site();
    await new Promise<void>((r) => server.listen(0, r));
    const { port } = server.address() as AddressInfo;
    origin = `http://127.0.0.1:${port}`;
    other = `http://localhost:${port}`;
    chrome = await launchChromium(exe!);
    session = await BrowserSession.connect(chrome.cdpUrl, { frameWaitMs: WAIT });
    tools = new ComputerTools({
      taskId: 't',
      browser: session,
      fs: { exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }), writeFile: async () => {} },
      outputs: { put: async () => 'ref' },
    });
  });
  afterAll(async () => {
    await session?.close();
    await chrome?.stop();
    server?.closeAllConnections();
    server?.close();
  });

  const openShop = (src: string, attrs = '') => session.open(`${origin}/shop?${new URLSearchParams({ src, attrs })}`);
  const timed = async () => {
    const start = Date.now();
    const read = await tools.execute('browser_read', {}, { seq: 1 });
    return { read, ms: Date.now() - start };
  };

  it.each([['같은 도메인', () => ''], ['다른 도메인', () => other]])('%s 결제 창의 칸이 올 때까지 기다려 읽는다', async (_name, base) => {
    await openShop(`${base()}/slow`);
    const { read } = await timed();
    expect(read.text).toContain('textbox "카드 번호"');
    expect(read.text).not.toContain(PENDING_FRAMES_NOTE);
  });

  it('끝내 안 뜨는 프레임은 한도 뒤에 빼고 읽고, 다음 읽기에서는 다시 기다리지 않는다', async () => {
    await openShop(`${other}/never`);
    const first = await timed();
    expect(first.read).toMatchObject({ ok: true });
    expect(first.read.text).toContain('합계');
    expect(first.read.text).toContain(PENDING_FRAMES_NOTE);
    expect(first.ms).toBeGreaterThanOrEqual(WAIT - 50);
    const second = await timed();
    expect(second.read.text).toContain(PENDING_FRAMES_NOTE);
    // 남는 것은 접근성 트리가 그 프레임을 보는 0.5초뿐이다.
    expect(second.ms).toBeLessThan(first.ms - WAIT / 2);
  });

  it.each([
    ['숨은', 'hidden'],
    ['불러오기를 미룬 숨은', 'loading="lazy" style="position:absolute;top:20000px;display:none"'],
  ])('%s 프레임은 기다리지 않는다', async (_name, attrs) => {
    await openShop(`${origin}/never`, attrs);
    const { read, ms } = await timed();
    expect(read.text).toContain('합계');
    expect(read.text).not.toContain(PENDING_FRAMES_NOTE);
    expect(ms).toBeLessThan(WAIT);
  });
});
