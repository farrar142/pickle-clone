import type { BrowserContext, Page } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BrowserSession } from '../src/browser.js';
import { ComputerTools, type OutputStore } from '../src/tools.js';
import type { FillTarget } from '../src/vault.js';
import { findChromium, launchChromium, type RunningChromium } from './chromium.js';
import { html, redirect, startFakeWeb, type Route } from './fakeWeb.js';

const exe = findChromium();
const inner = (s: BrowserSession) => s as unknown as { page: Page; vault: { o: { context: BrowserContext } } };
// 누가 봐도 가짜인 값
const PASSWORD = 'fake-password-000';
const CARD = '4111111111111111';

const form = `
<label>아이디 <input name="user" autocomplete="username"></label>
<label>비밀번호 <input id="pw" type="password"></label>
<button type="button" onclick="pw.type = pw.type === 'password' ? 'text' : 'password'">비밀번호 보기</button>
<label>일반 <input name="plain"></label>
<label>가린 <input name="masked" style="-webkit-text-security: disc"></label>
<label>찾기 <input type="search" name="find"></label>
<label>메모 <textarea></textarea></label>
<label>인증 <input autocomplete="one-time-code"></label>
<label>번호 <input autocomplete="cc-number"></label>
<label>보안 <input autocomplete="section-a cc-csc"></label>
<input aria-label="조각1" maxlength="4"><input aria-label="조각2" maxlength="4"><input aria-label="조각3" maxlength="4"><input aria-label="조각4" maxlength="4">
<p id="echo"></p>`;

const frameOf = (src: string, extra = '') => `<h1>바깥</h1><iframe ${extra} src="${src}"></iframe>`;

/** `/held` 는 답을 붙잡아 둔다. 시험이 받은 요청을 놓아 주면 로그인 화면이 온다. */
let onHeld: (release: () => void) => void = () => {};
const nextHeld = () => new Promise<() => void>((r) => (onHeld = r));

const route: Route = (_req, res, u) => {
  const { pathname: path } = u;
  if (path === '/held') return onHeld(() => html(res, form));
  if (path === '/form') return html(res, form);
  if (path === '/frame') return html(res, frameOf(u.searchParams.get('src')!, u.searchParams.get('sandbox') !== null ? `sandbox="${u.searchParams.get('sandbox')}"` : ''));
  if (path === '/blank') return html(res, `<iframe></iframe><script>const d = frames[0].document; d.body.innerHTML = '<label>번호 <input></label>';</script>`);
  if (path === '/data') return html(res, `<iframe src="data:text/html;charset=utf-8,<label>번호 <input></label>"></iframe>`);
  if (path === '/go') return redirect(res, u.searchParams.get('to')!);
  if (path === '/popup') return html(res, `<button onclick="window.open('${u.searchParams.get('to')}')">결제창</button>`);
  return html(res, `<a href="${u.searchParams.get('to') ?? '/form'}">이동</a>`);
};

describe.skipIf(!exe)('비밀 채우기·가리기 — 실제 Chromium', () => {
  let chrome: RunningChromium;
  let web: Awaited<ReturnType<typeof startFakeWeb>>;
  let session: BrowserSession;
  let tools: ComputerTools;
  const stored: string[] = [];
  const outputs: OutputStore = {
    put: async (o) => {
      stored.push(new TextDecoder().decode(o.data));
      return 'ref';
    },
  };
  const files = new Map<string, string>();

  const connect = async (): Promise<void> => {
    await session?.close();
    session = await BrowserSession.connect(chrome.cdpUrl, { actionTimeoutMs: 3000, allowHttpHosts: ['staging.fake.example'] });
    tools = new ComputerTools({ taskId: 'task-1', browser: session, outputs, fs: { exec: async (_c, a) => ({ exitCode: 0, stdout: `${a.at(-1)}\n`, stderr: '' }), writeFile: async (p, d) => void files.set(p, new TextDecoder().decode(d)), readFile: async () => new Uint8Array() } });
  };
  beforeAll(async () => {
    web = await startFakeWeb(route);
    chrome = await launchChromium(exe!, [...web.args, '--site-per-process']);
  });
  // 채운 표시·탭의 지난 길은 세션의 것이라 시험마다 새로 붙는다.
  beforeEach(async () => {
    for (const p of session ? inner(session).vault.o.context.pages().slice(1) : []) await p.close();
    await connect();
    await inner(session).page.goto('about:blank');
    await connect();
  });
  afterAll(async () => {
    await session?.close();
    await chrome?.stop();
    await web?.stop();
  });

  const read = async (): Promise<string> => (await tools.execute('browser_read', {}, { seq: 1 })).text;
  /** 접근성 트리에서 이름이 `name` 인 칸의 ref. */
  const ref = async (name: string): Promise<string> => {
    const text = (await session.read()).snapshot;
    const found = new RegExp(`(?:textbox|searchbox|button|link) "${name}[^"]*"[^\\n]*?\\[ref=(\\w+)\\]`).exec(text)?.[1];
    if (!found) throw new Error(`${name} 없음:\n${text}`);
    return found;
  };
  const target = async (names: string[], field: FillTarget['field'], o: Partial<FillTarget> = {}): Promise<FillTarget> => {
    const refs: string[] = [];
    for (const n of names) refs.push(await ref(n));
    return { refs, field, sites: ['shop.example'], allowPlain: false, ...o };
  };
  const fill = async (t: FillTarget, value: string): Promise<void> => {
    const held = await session.vault.hold(t);
    try {
      await held.fill(value);
    } finally {
      await held.dispose();
    }
  };
  const values = () => inner(session).page.evaluate(() => Array.from(document.querySelectorAll('input'), (i) => (i as HTMLInputElement).value).join('|')) as Promise<string>;

  it('하위 도메인은 넣고, 비슷한 이름·punycode·http 는 거절한다', async () => {
    await session.open('https://login.shop.example/form');
    const held = await session.vault.hold(await target(['비밀번호'], 'password'));
    expect(held.site).toEqual({ origin: 'https://login.shop.example', host: 'login.shop.example', topHost: 'login.shop.example' });
    expect(held.cardChain).toBeNull();
    await held.dispose();
    for (const url of ['https://shop.example.evil.example/form', 'https://xn--shp-jua.example/form', 'http://shop.example/form']) {
      await session.open(url);
      await expect(fill(await target(['비밀번호'], 'password'), PASSWORD), url).rejects.toThrow(/넣지 않는다/);
      expect(await values()).not.toContain(PASSWORD);
    }
  });

  it('허용한 스테이징 호스트의 http 는 https origin 으로 넣는다', async () => {
    await session.open('http://staging.fake.example/form');
    const held = await session.vault.hold(await target(['비밀번호'], 'password', { sites: ['fake.example'] }));
    expect(held.site.origin).toBe('https://staging.fake.example');
    await held.dispose();
  });

  it('프레임의 주소로 판정한다. 리다이렉트는 닿은 곳으로', async () => {
    await session.open('https://evil.example/frame?src=https://shop.example/form');
    expect((await session.vault.currentSite()).host).toBe('shop.example');
    await fill(await target(['비밀번호'], 'password'), PASSWORD);

    await session.open('https://shop.example/frame?src=https://evil.example/form');
    await expect(fill(await target(['비밀번호'], 'password'), PASSWORD)).rejects.toThrow('evil.example');

    await session.open('https://shop.example/go?to=https://evil.example/form');
    await expect(fill(await target(['비밀번호'], 'password'), PASSWORD)).rejects.toThrow('evil.example');

    await session.open('https://shop.example/frame?sandbox=allow-scripts+allow-same-origin&src=https://shop.example/form');
    await expect(fill(await target(['비밀번호'], 'password'), PASSWORD)).rejects.toThrow('sandbox');
  });

  it('안쪽 프레임이 늦게 떠도 그 프레임을 기다려 판정한다', async () => {
    const held = nextHeld();
    await session.open('https://evil.example/frame?src=https://shop.example/held');
    const release = await held;
    const site = session.vault.currentSite();
    // 판정이 먼저 보낸 물음이 있으면 이 왕복 전에 답이 정해진다. 그 뒤에 프레임을 보낸다.
    await inner(session).page.evaluate(() => 0);
    release();
    expect((await site).host).toBe('shop.example');
  });

  it('field 마다 넣을 수 있는 칸이 다르다', async () => {
    await session.open('https://shop.example/form');
    const refused: Array<[string, FillTarget['field']]> = [['일반', 'password'], ['일반', 'value'], ['가린', 'password'], ['찾기', 'totp'], ['메모', 'card_number'], ['비밀번호 보기', 'totp']];
    for (const [name, field] of refused) await expect(session.vault.hold(await target([name], field)), `${name} ${field}`).rejects.toThrow('칸');
    await fill(await target(['가린'], 'value'), 'aaa-fake');
    await fill(await target(['일반'], 'value', { allowPlain: true }), 'bbb-fake');
    await fill(await target(['인증'], 'totp'), '000000');
    expect(await values()).toContain('bbb-fake');
  });

  it('나뉜 칸에 maxlength 만큼 차례로 넣는다. 모자라면 아무것도 넣지 않는다', async () => {
    await session.open('https://shop.example/form');
    await expect(fill(await target(['조각1', '조각2'], 'card_number', { sites: null }), CARD)).rejects.toThrow('모자란다');
    expect(await values()).not.toContain('4111');
    await fill(await target(['조각1', '조각2', '조각3', '조각4'], 'card_number', { sites: null }), CARD);
    expect(await values()).toContain('4111|1111|1111|1111');
    expect(await read()).not.toContain('"4111"');
    expect(await read()).not.toContain('"1111"');
    // 끝 네 자리는 마지막 칸의 값과 같아도 글에서 보인다. 카드 번호는 계속 가린다.
    expect(await session.vault.redact('저장한 카드 끝 1111')).toBe('저장한 카드 끝 1111');
    expect(await session.vault.redact(`번호 ${CARD}`)).not.toContain(CARD);
  });

  it('잡은 뒤에 화면이 넘어가면 넣지 않고, 오류 글에 값이 없다', async () => {
    await session.open('https://shop.example/form');
    const held = await session.vault.hold(await target(['비밀번호'], 'password'));
    await session.open('https://evil.example/form');
    const error = await held.fill(PASSWORD).then(
      () => null,
      (e: Error) => e,
    );
    expect(error?.name).toBe('BrowserToolError');
    expect(error?.message).not.toContain(PASSWORD);
    expect(await values()).not.toContain(PASSWORD);

    // Playwright 의 채우기 오류(숫자 칸에 글자)는 원문에 값이 있다.
    await session.open('https://shop.example/form');
    await inner(session).page.evaluate(() => ((document.querySelector('[name=plain]') as HTMLInputElement).type = 'number'));
    const spin = /spinbutton "일반"[^\n]*?\[ref=(\w+)\]/.exec((await session.read()).snapshot)![1]!;
    const bad = await fill({ refs: [spin], field: 'value', sites: ['shop.example'], allowPlain: true }, PASSWORD).then(
      () => null,
      (e: Error) => e,
    );
    expect(bad?.name).toBe('BrowserToolError');
    expect(bad?.message).not.toContain(PASSWORD);
  });

  it('browser_type 은 비밀번호·카드·인증번호 칸을 거절한다', async () => {
    await session.open('https://shop.example/form');
    for (const name of ['비밀번호', '인증', '번호', '보안']) {
      const out = await tools.execute('browser_type', { ref: await ref(name), text: 'x' }, { seq: 2 });
      expect(out, name).toMatchObject({ ok: false, text: expect.stringContaining('비밀 도구') });
    }
    await fill(await target(['비밀번호'], 'password'), PASSWORD);
    await session.click(await ref('비밀번호 보기'));
    expect(await tools.execute('browser_type', { ref: await ref('비밀번호'), text: 'x' }, { seq: 3 })).toMatchObject({ ok: false });
    expect(await tools.execute('browser_type', { ref: await ref('아이디'), text: 'user@example.com' }, { seq: 4 })).toMatchObject({ ok: true });
  });

  it('「비밀번호 보기」와 되비춘 글·주소·파일에서 값을 가린다. 원문 저장도 가린 글이다', async () => {
    await session.open('https://shop.example/form');
    await fill(await target(['비밀번호'], 'password'), PASSWORD);
    await session.click(await ref('비밀번호 보기'));
    await inner(session).page.evaluate((v: string) => {
      document.getElementById('echo')!.textContent = `입력값 ${v}`;
      history.pushState(null, '', `/form?q=${encodeURIComponent(v)}`);
    }, PASSWORD);
    stored.length = 0;
    const text = await read();
    expect(text).toContain('••••');
    for (const out of [text, stored.join()]) expect(out).not.toContain(PASSWORD);
    await tools.execute('file_write', { path: 'a.md', content: `pw=${PASSWORD} card=${CARD}` }, { seq: 5 });
    expect(files.get('/workspace/tasks/task-1/a.md')).toBe('pw=•••• card=•••• 1111');
    expect(await session.vault.redact(PASSWORD)).toBe('••••');
    await session.close();
    expect(await session.vault.redact(`닫은 뒤 ${PASSWORD}`)).toBe('닫은 뒤 ••••');
  });

  it('값을 채웠거나 입력 카드를 띄운 작업은 화면 사진을 거절하고, 표시를 되살린다', async () => {
    await session.open('https://shop.example/form');
    expect((await tools.execute('browser_screenshot', {}, { seq: 6 })).ok).toBe(true);
    await fill(await target(['비밀번호'], 'password'), PASSWORD);
    expect(await tools.execute('browser_screenshot', {}, { seq: 7 })).toMatchObject({ ok: false, text: expect.stringContaining('화면 사진') });
    const mark = session.vault.mark();
    expect(mark).toEqual({ screenshotBlocked: true, filledHosts: ['shop.example'] });

    await connect();
    session.vault.restoreMark(mark);
    expect((await tools.execute('browser_screenshot', {}, { seq: 8 })).ok).toBe(false);
    await connect();
    session.vault.blockScreenshot();
    expect((await tools.execute('browser_screenshot', {}, { seq: 9 })).ok).toBe(false);
  });

  const chain = async (name = '번호'): Promise<string[] | null> => {
    const held = await session.vault.hold(await target([name], 'card_number', { sites: null }));
    await held.dispose();
    return held.cardChain;
  };

  it('새 탭 화면에서 시작한 탭은 about:blank 로 바꾸고, 쓰던 화면은 그대로 둔다', async () => {
    await inner(session).page.goto('chrome://newtab/');
    await connect();
    expect((await session.info()).url).toBe('about:blank');
    await session.open('https://shop.example/frame?src=https://pay.example/form');
    expect(await chain()).toEqual(['shop.example', 'pay.example']);
    await connect();
    expect((await session.info()).url).toBe('https://shop.example/frame?src=https://pay.example/form');
  });

  it('카드 체인: 프레임·about:blank·도메인이 바뀐 이동', async () => {
    await session.open('https://shop.example/frame?src=https://pay.example/form');
    expect(await chain()).toEqual(['shop.example', 'pay.example']);
    await session.open('https://shop.example/blank');
    expect(await chain()).toEqual(['shop.example']);
    // 직전 최상위: 호스팅 결제 페이지로 넘어갔고, 그 안에서 한 번 더 움직여도 남는다.
    await session.open('https://shop.example/');
    await session.open('https://pg.example/form');
    expect(await chain()).toEqual(['shop.example', 'pg.example']);
    await session.open('https://pg.example/form?step=2');
    expect(await chain()).toEqual(['shop.example', 'pg.example']);
  });

  it('카드 체인: 팝업은 연 탭을 앞에 붙인다', async () => {
    await session.open('https://shop.example/popup?to=https://pg.example/form');
    const popup = inner(session).vault.o.context.waitForEvent('page');
    await session.click(await ref('결제창'));
    await (await popup).waitForLoadState('domcontentloaded');
    expect((await chain())!.slice(-2)).toEqual(['shop.example', 'pg.example']);
  });

  it('카드 체인: http·data:·출처 없는 sandbox·IP 가 섞이면 거절한다', async () => {
    for (const url of [
      'http://shop.example/frame?src=https://pay.example/form',
      'https://shop.example/data',
      'https://shop.example/frame?sandbox=allow-scripts&src=https://pay.example/form',
      'https://203.0.113.5/frame?src=https://pay.example/form',
    ]) {
      await session.open(url);
      await expect(chain(), url).rejects.toThrow(/넣지 않는다|넣을 수 없는/);
    }
  });
});
