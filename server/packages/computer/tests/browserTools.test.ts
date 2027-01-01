import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BrowserSession } from '../src/browser.js';
import { ComputerTools, type OutputStore } from '../src/tools.js';
import type { ComputerFs } from '../src/fs.js';
import type { Press } from '../src/press.js';
import { findChromium, launchChromium, type RunningChromium } from './chromium.js';
import { startSite } from './site.js';

const exe = findChromium();

// CI 에서 Chromium 이 없어 시험이 조용히 건너뛰어지면 안 된다.
it.runIf(process.env.CI)('CI 에는 시험용 Chromium 이 있다', () => {
  expect(exe).toBeTruthy();
});

describe.skipIf(!exe)('컴퓨터 도구 — 실제 Chromium 에 CDP 로 붙어 로컬 고정 사이트를 다룬다', () => {
  let chrome: RunningChromium;
  let site: Awaited<ReturnType<typeof startSite>>;
  let session: BrowserSession;
  const stored: Array<{ kind: string; size: number; seq: number; text: string }> = [];
  const outputs: OutputStore = {
    async put(o) {
      stored.push({ kind: o.kind, size: o.data.byteLength, seq: o.seq, text: new TextDecoder().decode(o.data) });
      return `outputs/${o.taskId}/${o.seq}.${o.kind}`;
    },
  };
  const written = new Map<string, string>();
  const fs: ComputerFs = {
    exec: async (c, args) => {
      if (c === 'rm') await rm(args.at(-1)!, { force: true });
      return { exitCode: 0, stdout: `${args.at(-1)}\n`, stderr: '' };
    },
    writeFile: async (p, d) => void written.set(p, new TextDecoder().decode(d)),
    readFile: async (p) => new Uint8Array(await readFile(p)),
  };
  let tools: ComputerTools;
  let downloadDir: string;
  const refOf = (text: string, line: RegExp) => new RegExp(`${line.source}[^\\n]*\\[ref=(\\w+)\\]`).exec(text)![1]!;

  beforeAll(async () => {
    site = await startSite();
    chrome = await launchChromium(exe!);
    session = await BrowserSession.connect(chrome.cdpUrl);
    downloadDir = await mkdtemp(join(tmpdir(), 'pickle-download-'));
    tools = new ComputerTools({ taskId: 'task-1', browser: session, fs, outputs, downloadDir, maxTransferBytes: 1000 });
  });
  afterAll(async () => {
    await session?.close();
    await chrome?.stop();
    await site?.stop();
    await rm(downloadDir, { recursive: true, force: true });
  });

  it('파일 칸과 파일 고르기 단추에 받은 파일을 넣고, 파일이 아닌 요소에는 넣지 않는다', async () => {
    await tools.execute('browser_open', { url: `${site.origin}/upload` }, { seq: 901 });
    const read = await tools.execute('browser_read', {}, { seq: 902 });
    const file = { name: '등본.pdf', mime: 'application/pdf', data: new TextEncoder().encode('hello') };
    const input = refOf(read.text, /button "첨부 파일"/);
    expect(await session.uploadTarget(input)).toEqual({ host: new URL(site.origin).host, to: 'example.com' });
    expect((await tools.execute('browser_upload', { ref: input }, { seq: 903 })).ok).toBe(false);
    expect((await tools.execute('browser_upload', { ref: input }, { seq: 904, file })).ok).toBe(true);
    await expect.poll(async () => (await session.info()).title).toBe('등본.pdf:5');
    expect((await tools.execute('browser_upload', { ref: refOf(read.text, /button "파일 고르기"/) }, { seq: 905, file })).ok).toBe(true);
    await expect.poll(async () => (await session.info()).title).toBe('숨은 칸 등본.pdf');
    expect((await tools.execute('browser_upload', { ref: refOf(read.text, /button "그냥 단추"/) }, { seq: 906, file })).ok).toBe(false);
  }, 20_000);

  it('눌러서 내려받은 파일을 받은 곳과 함께 돌려주고, 크기 한도를 넘으면 받지 않는다', async () => {
    await tools.execute('browser_open', { url: `${site.origin}/files` }, { seq: 911 });
    const read = await tools.execute('browser_read', {}, { seq: 912 });
    const got = await tools.execute('browser_download', { ref: refOf(read.text, /link "증명서 받기"/) }, { seq: 913 });
    expect(got.ok, got.text).toBe(true);
    expect(got.attach).toMatchObject({ name: 'certificate.pdf', source: new URL(site.origin).host });
    expect(got.attach!.data.byteLength).toBe(12);
    const big = await tools.execute('browser_download', { ref: refOf(read.text, /link "큰 파일"/) }, { seq: 914 });
    expect(big).toMatchObject({ ok: false, text: expect.stringContaining('너무 커서') });
    expect(big.attach).toBeUndefined();
  });

  it('보내는 화면 사진은 카드 번호·비밀번호·인증번호 칸을 덮어 찍고 모델에게는 이미지를 주지 않는다', async () => {
    await tools.execute('browser_open', { url: `${site.origin}/confirm` }, { seq: 921 });
    const plain = await tools.execute('browser_screenshot', {}, { seq: 922 });
    const sent = await tools.execute('browser_screenshot', { send: true }, { seq: 923 });
    expect(sent.ok, sent.text).toBe(true);
    expect(sent.image).toBeUndefined();
    expect(sent.attach).toMatchObject({ mime: 'image/png', source: new URL(site.origin).host });
    expect(Buffer.from(sent.attach!.data).equals(Buffer.from(plain.image!.data))).toBe(false);
  });

  it('새 창이 닫히면 연 창으로 돌아가 다음 동작이 이어진다', async () => {
    const ref = (text: string, name: string) => new RegExp(`button "${name}"[^\\n]*\\[ref=(\\w+)\\]`).exec(text)![1];
    await tools.execute('browser_open', { url: `${site.origin}/shop` }, { seq: 101 });
    const shop = await tools.execute('browser_read', {}, { seq: 102 });
    await tools.execute('browser_click', { ref: ref(shop.text, '로그인 창') }, { seq: 103 });
    await expect.poll(async () => (await session.info()).url).toBe(`${site.origin}/login`);
    const popup = await tools.execute('browser_read', {}, { seq: 104 });
    const done = ref(popup.text, '마치기');

    const closed = await tools.execute('browser_click', { ref: done }, { seq: 105 });
    expect(closed.ok, closed.text).toBe(true);
    await expect.poll(async () => (await session.info()).url).toBe(`${site.origin}/shop`);

    // 닫힌 창에서 읽은 ref 는 다른 창의 요소를 가리킬 수 있다.
    const stale = await tools.execute('browser_click', { ref: done }, { seq: 106 });
    expect(stale.ok).toBe(false);
    expect(closed.text + stale.text).toContain('창이 닫혀');

    const back = await tools.execute('browser_read', {}, { seq: 107 });
    expect(back.ok, back.text).toBe(true);
    expect(back.text).toContain('가게');
    const again = await tools.execute('browser_click', { ref: ref(back.text, '로그인 창') }, { seq: 108 });
    expect(again.ok, again.text).toBe(true);
    expect(again.text).not.toContain('창이 닫혀');
    // 새 창이 늦게 붙으면 다음 시험이 연 화면 대신 이 창을 읽는다.
    await expect.poll(async () => (await session.info()).url).toBe(`${site.origin}/login`);
  });

  it('누르기 직전의 판정은 실제 요소의 이름과 그때의 화면을 받고, 막으면 누르지 않는다', async () => {
    await tools.execute('browser_open', { url: `${site.origin}/press` }, { seq: 151 });
    const read = await tools.execute('browser_read', {}, { seq: 152 });
    const ref = (line: RegExp) => new RegExp(`${line.source}[^\\n]*\\[ref=(\\w+)\\]`).exec(read.text)![1];
    const seen: Press[] = [];
    const gate = async (p: Press) => (seen.push(p), '막음');
    const clicked = await tools.execute('browser_click', { ref: ref(/button "감싼 것"/) }, { seq: 153, gate });
    await tools.execute('browser_click', { ref: ref(/img "구매하기"/) }, { seq: 154, gate });
    await tools.execute('browser_click', { ref: ref(/radio "카드 결제"/) }, { seq: 155, gate });
    const sent = await tools.execute('browser_type', { ref: ref(/textbox "수량"/), text: '1', submit: true }, { seq: 156, gate });
    expect(clicked).toMatchObject({ ok: false, text: expect.stringContaining('막음') });
    expect(sent.ok).toBe(false);
    expect(seen.map((p) => [p.names.join('|'), p.pick, p.role])).toEqual([['감싼 것|결제하기', false, 'button'], ['구매하기', false, 'button'], ['', true, 'radio'], ['송금하기', false, 'enter']]);
    expect(seen[0]!.around).toContain('결제');
    expect(seen[0]).toMatchObject({ cardField: true, headings: ['주문서'], url: `${site.origin}/press` });
    expect(seen[0]!.text).toContain('총 결제금액 12,000원');
    expect(site.hits.filter((h) => h.startsWith('/press'))).toEqual(['/press']);
  });

  it('저장하는 읽기 결과의 첫 줄에 제목과 쿼리·조각 없는 주소를 가려서 남기고, 모델에게 주는 글은 그대로다', async () => {
    const url = `${site.origin}/key/fake-secret-value?token=abc#part`;
    await tools.execute('browser_open', { url }, { seq: 201 });
    const read = await tools.execute('browser_read', {}, { seq: 202 });
    const [first, ...rest] = stored.find((x) => x.seq === 202)!.text.split('\n');
    expect(first).toBe(`열쇠 •••• — ${site.origin}/key/••••`);
    expect(read.text).toBe(`열쇠 •••• — ${site.origin}/key/••••?token=abc#part\n${rest.join('\n')}`);
  });

  it('열기 → 읽기 → 입력 → 클릭 → 스크린샷 → 파일 쓰기', async () => {
    const open = await tools.execute('browser_open', { url: `${site.origin}/` }, { seq: 1 });
    expect(open).toMatchObject({ ok: true, label: '127.0.0.1 페이지를 읽었어요' });
    expect(open.text).toContain('홈');

    const read = await tools.execute('browser_read', {}, { seq: 2 });
    expect(read.ok).toBe(true);
    expect(read.outputRef).toBe('outputs/task-1/2.a11y');
    const input = /textbox[^\n]*\[ref=(\w+)\]/.exec(read.text)?.[1];
    const button = /button "찾기"[^\n]*\[ref=(\w+)\]/.exec(read.text)?.[1];
    expect(input, read.text).toBeTruthy();
    expect(button, read.text).toBeTruthy();

    const typed = await tools.execute('browser_type', { ref: input, text: '피클' }, { seq: 3 });
    expect(typed.ok).toBe(true);
    const clicked = await tools.execute('browser_click', { ref: button }, { seq: 4 });
    expect(clicked.ok).toBe(true);
    expect(clicked.label).toContain('」 버튼을 눌렀어요');
    expect(clicked.text).toContain('검색 결과');
    expect(site.hits).toContain(`/search?q=${encodeURIComponent('피클')}`);

    const after = await tools.execute('browser_read', {}, { seq: 5 });
    expect(after.text).toContain('결과: 피클');

    const shot = await tools.execute('browser_screenshot', {}, { seq: 6 });
    expect(shot.image?.mime).toBe('image/png');
    expect(shot.image!.data.byteLength).toBeGreaterThan(100);
    expect(shot.outputRef).toBe('outputs/task-1/6.screenshot');

    const w = await tools.execute('file_write', { path: 'report.md', content: '# 결과' }, { seq: 7 });
    expect(w).toMatchObject({ ok: true, label: 'report.md 파일을 썼어요', file: { path: 'report.md' } });
    expect(written.get('/workspace/tasks/task-1/report.md')).toBe('# 결과');
  });

  it('링크 클릭과 type submit 으로 이동한다', async () => {
    await tools.execute('browser_open', { url: `${site.origin}/` }, { seq: 10 });
    const read = await tools.execute('browser_read', {}, { seq: 11 });
    const link = /link "소개로 가기"[^\n]*\[ref=(\w+)\]/.exec(read.text)?.[1];
    const c = await tools.execute('browser_click', { ref: link }, { seq: 12 });
    expect(c.text).toContain('소개 페이지');

    await tools.execute('browser_open', { url: `${site.origin}/` }, { seq: 13 });
    const r2 = await tools.execute('browser_read', {}, { seq: 14 });
    const input = /textbox[^\n]*\[ref=(\w+)\]/.exec(r2.text)?.[1];
    const t = await tools.execute('browser_type', { ref: input, text: '엔터', submit: true }, { seq: 15 });
    expect(t.text).toContain('검색 결과');
  });

  it('누른 뒤 새로 뜬 주문 번호를 결과에 싣는다. 새로 연 페이지의 번호는 싣지 않는다(#269)', async () => {
    await tools.execute('browser_open', { url: `${site.origin}/order` }, { seq: 16 });
    const read = await tools.execute('browser_read', {}, { seq: 17 });
    const button = /button "주문하기"[^\n]*\[ref=(\w+)\]/.exec(read.text)?.[1];
    const done = await tools.execute('browser_click', { ref: button }, { seq: 18 });
    expect(done.receipts).toEqual(['주문 번호 P-1A2B3C4D']);
    expect(done.text).toContain('주문 번호 P-1A2B3C4D');
    await tools.execute('browser_open', { url: `${site.origin}/done` }, { seq: 19 });
    expect((await tools.execute('browser_read', {}, { seq: 19 })).receipts).toBeUndefined();
  });

  it('도구 오류는 던지지 않고 ok:false 로 돌려준다', async () => {
    expect(await tools.execute('browser_open', { url: 'file:///etc/passwd' }, { seq: 20 })).toMatchObject({ ok: false });
    expect(await tools.execute('browser_open', { url: 'javascript:alert(1)' }, { seq: 21 })).toMatchObject({ ok: false });
    expect(await tools.execute('browser_click', { ref: 'e9999' }, { seq: 22 })).toMatchObject({ ok: false });
    expect(await tools.execute('browser_click', { ref: '"; drop' }, { seq: 23 })).toMatchObject({ ok: false });
    expect(await tools.execute('file_write', { path: '../x.md', content: 'x' }, { seq: 24 })).toMatchObject({ ok: false });
    expect(await tools.execute('nope', {}, { seq: 25 })).toMatchObject({ ok: false });
  });

  it('긴 접근성 트리는 모델 글만 자르고 원문은 저장소로 간다', async () => {
    await tools.execute('browser_open', { url: `data:text/html,x` }, { seq: 30 }); // 거부(data:)
    const big = await startBigSite();
    try {
      await tools.execute('browser_open', { url: `${big.origin}/` }, { seq: 31 });
      stored.length = 0;
      const r = await tools.execute('browser_read', {}, { seq: 32 });
      expect(r.text.length).toBeLessThan(21_000);
      expect(r.text).toContain('길어서');
      expect(stored.find((s) => s.seq === 32)!.size).toBeGreaterThan(20_000);
    } finally {
      await big.stop();
    }
  });
  it('접근이 막힌 페이지는 열기·읽기가 실패이고, 오류 번호를 모델에 주지 않는다', async () => {
    const opened = await tools.execute('browser_open', { url: `${site.origin}/refused` }, { seq: 201 });
    expect(opened.ok).toBe(false);
    expect(opened.text).toContain('접근을 막아');
    expect(opened.text).not.toContain('HTTP 403');
    const read = await tools.execute('browser_read', {}, { seq: 202 });
    expect(read.ok).toBe(false);
    expect(read.text).toContain('접근할 수 없습니다');

    await tools.execute('browser_open', { url: `${site.origin}/about` }, { seq: 203 });
    expect((await tools.execute('browser_read', {}, { seq: 204 })).ok).toBe(true);
  });

  it('Enter 는 글을 넣은 화면을 보고 판정하고, 누름이 나가지 않았으면 되돌리라고 알린다', async () => {
    const short = await BrowserSession.connect(chrome.cdpUrl, { actionTimeoutMs: 500 });
    try {
      const shortTools = new ComputerTools({ taskId: 'task-2', browser: short, fs, outputs });
      await shortTools.execute('browser_open', { url: `${site.origin}/press` }, { seq: 162 });
      const read = await shortTools.execute('browser_read', {}, { seq: 163 });
      const ref = (line: RegExp) => new RegExp(`${line.source}[^\\n]*\\[ref=(\\w+)\\]`).exec(read.text)![1];
      const seen: Press[] = [];
      let undone = 0;
      const gate = async (p: Press) => (seen.push(p), async () => void (undone += 1));
      const clicked = await shortTools.execute('browser_click', { ref: ref(/button "비활성 결제"/) }, { seq: 164, gate });
      expect(clicked.ok).toBe(false);
      expect(undone).toBe(1);
      // 누름이 나간 뒤의 실패는 되돌리지 않는다.
      const slow = await shortTools.execute('browser_click', { ref: ref(/button "느린 결제"/) }, { seq: 169, gate });
      expect(slow.ok).toBe(false);
      expect(undone).toBe(1);

      const hold = async (p: Press) => (seen.push(p), '막음');
      // 스크립트를 달지 않은 링크만 주소를 싣는다.
      for (const [name, link] of [['소개 보기', `${site.origin}/about`], ['담당 링크', undefined], ['맨 위', undefined]] as const) {
        await shortTools.execute('browser_click', { ref: ref(new RegExp(`link "${name}"`)) }, { seq: 170, gate: hold });
        expect(seen.at(-1)!.link).toBe(link);
      }
      await shortTools.execute('browser_type', { ref: ref(/textbox "메모"/), text: '12,000원', submit: true }, { seq: 165, gate: hold });
      expect(seen.at(-1)).toMatchObject({ names: expect.arrayContaining(['밖의 결제']), pick: false });
      const typed = await shortTools.execute('browser_type', { ref: ref(/textbox "메모"/), text: '한 줄\n' }, { seq: 166, gate: hold });
      expect(typed).toMatchObject({ ok: false, text: expect.stringContaining('막음') });
      expect(site.hits.filter((h) => h.startsWith('/press?'))).toEqual([]);

      // 내 탭에서 누르지 않을 것이 분명한 양식은 판정에 올리지 않는다.
      const tab = (await (await fetch(new URL(`/json/new?${site.origin}/press`, chrome.cdpUrl), { method: 'PUT' })).json()) as { id: string };
      await short.lend(async () => tab.id);
      const mine = await shortTools.execute('browser_read', {}, { seq: 167 });
      const before = seen.length;
      const refused = await shortTools.execute('browser_click', { ref: new RegExp(`button "새 창 결제"[^\\n]*\\[ref=(\\w+)\\]`).exec(mine.text)![1] }, { seq: 168, gate: hold });
      expect(refused).toMatchObject({ ok: false, text: expect.stringContaining('새 창으로 보내는 양식') });
      expect(seen).toHaveLength(before);
      await fetch(new URL(`/json/close/${tab.id}`, chrome.cdpUrl));
    } finally {
      await short.close();
    }
  });
});

async function startBigSite() {
  const { createServer } = await import('node:http');
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<!doctype html><title>큼</title><body>${Array.from({ length: 1500 }, (_, i) => `<p>문단 ${i} 가나다라마바사 아자차카타파하</p>`).join('')}</body>`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as import('node:net').AddressInfo).port;
  return { origin: `http://127.0.0.1:${port}`, stop: () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }) };
}
