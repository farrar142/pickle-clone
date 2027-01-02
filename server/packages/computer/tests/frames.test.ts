import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BrowserSession } from '../src/browser.js';
import type { Press } from '../src/press.js';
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
    // 문서는 다 받았는데 칸은 그 뒤에 그려진다: 기다릴 일이 없어 보이는 빈 프레임(#346).
    if (u.pathname === '/late') return void res.end('<meta charset="utf-8"><body><script>setTimeout(() => document.body.insertAdjacentHTML("beforeend", "<label>카드 번호<input></label>"), 150)</script>');
    if (u.pathname === '/nobody') return void res.end('<meta charset="utf-8"><body><script>document.body.remove()</script>');
    if (u.pathname === '/allow') return void res.end(`<!doctype html><meta charset="utf-8"><button>허용</button><iframe src="${u.searchParams.get('src')}"></iframe>`);
    if (u.pathname === '/blank') return void res.end('<meta charset="utf-8"><body>');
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
      fs: { exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }), writeFile: async () => {}, readFile: async () => new Uint8Array() },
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

  it.each([['같은 도메인', () => ''], ['다른 도메인', () => other]])('%s 문서를 받고도 빈 프레임은 내용이 생길 때까지 기다려 읽는다(#346)', async (_name, base) => {
    await openShop(`${base()}/late`);
    const { read } = await timed();
    expect(read.text).toContain('textbox "카드 번호"');
    expect(read.text).not.toContain(PENDING_FRAMES_NOTE);
  });

  it('미리 기다리지 못한 채 읽혀 트리의 프레임이 비어도, 읽은 것을 보고 다시 읽는다(#346)', async () => {
    // 부하가 걸린 기계에서는 기다림이 프레임을 놓쳤다. 그 길을 기다림을 빼서 만든다.
    const skipped = vi.spyOn(session as unknown as { awaitFrames(): Promise<number> }, 'awaitFrames').mockResolvedValue(0);
    try {
      await openShop(`${other}/late`);
      const { read } = await timed();
      expect(read.text).toContain('textbox "카드 번호"');
      expect(read.text).not.toContain(PENDING_FRAMES_NOTE);
    } finally {
      skipped.mockRestore();
    }
  });

  it.each([
    ['/blank', false],
    ['/nobody', true],
  ])('누름 관문에 프레임(%s)의 글을 읽지 못했는지 알린다', async (frame, unread) => {
    await session.open(`${origin}/allow?${new URLSearchParams({ src: frame })}`);
    const { read } = await timed();
    const seen: Press[] = [];
    await tools.execute('browser_click', { ref: /button "허용"[^\n]*\[ref=(\w+)\]/.exec(read.text)![1] }, { seq: 2, gate: async (p) => (seen.push(p), '막음') });
    expect(seen.map((p) => p.unread === true)).toEqual([unread]);
  });

  it('감시를 켠 채 빈 프레임이 남으면 주소 없이 진단을 낸다(#350)', async () => {
    const reports: unknown[] = [];
    const guarded = await BrowserSession.connect(chrome.cdpUrl, { frameWaitMs: WAIT, guard: { allow: () => true }, onEmptyFrame: (r) => reports.push(r) });
    try {
      await guarded.open(`${origin}/shop?${new URLSearchParams({ src: `${other}/blank`, attrs: '' })}`);
      await guarded.read();
      expect(reports).toHaveLength(1);
      expect(reports[0]).toMatchObject({ pending: 1, frames: [{ kind: 'normal', state: 'complete 0' }], documents: expect.arrayContaining(['200']), guard: { paused: [], errors: expect.any(Array) } });
      expect(JSON.stringify(reports[0])).not.toContain('localhost');
    } finally {
      await guarded.close();
    }
  });

  it.each([['다시 꽂아 연다', false, 1], ['프레임 안을 누른 뒤에는 다시 꽂지 않는다', true, 0]])('잃은 프레임은 %s(#350)', async (_name, acted, remounted) => {
    const reports: Array<{ remounted: number }> = [];
    const lossy = await BrowserSession.connect(chrome.cdpUrl, { frameWaitMs: WAIT, onEmptyFrame: (r) => reports.push(r) });
    const inner = lossy as unknown as { actedInFrame: boolean; emptyFrames(s: string): Promise<{ count: number; all: Array<{ frame: unknown }>; waiting: Array<{ frame: unknown }> }> };
    const real = inner.emptyFrames.bind(lossy);
    let dropped: unknown;
    // Playwright 가 프레임을 잃은 것처럼: 처음 본 빈 프레임의 contentFrame 을 끝까지 없다고 한다.
    vi.spyOn(inner, 'emptyFrames').mockImplementation(async (s) => {
      const r = await real(s);
      dropped ??= r.waiting[0]?.frame;
      const lose = (w: { frame: unknown }) => (w.frame === dropped ? { ...w, frame: null } : w);
      return { ...r, all: r.all.map(lose), waiting: r.waiting.map(lose) };
    });
    try {
      await lossy.open(`${origin}/shop?${new URLSearchParams({ src: `${other}/blank`, attrs: '' })}`);
      inner.actedInFrame = acted;
      await lossy.read();
      expect(reports[0]?.remounted).toBe(remounted);
    } finally {
      await lossy.close();
    }
  });

  it('끝까지 빈 프레임은 결과에 적고, 다음 읽기에서는 다시 기다리지 않는다', async () => {
    await openShop(`${other}/blank`);
    const first = await timed();
    expect(first.read.text).toContain(PENDING_FRAMES_NOTE);
    const second = await timed();
    expect(second.read.text).toContain(PENDING_FRAMES_NOTE);
    // 러너가 붐비면 읽기 자체가 0.3초를 넘는다(CI 312ms). 첫 읽기와 견줘 기다림만 본다.
    expect(second.ms).toBeLessThan(first.ms - WAIT / 2);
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
