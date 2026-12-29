import type { Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BrowserSession } from '../src/browser.js';
import { findChromium, launchChromium, type RunningChromium } from './chromium.js';
import { html, startFakeWeb, type Route } from './fakeWeb.js';

const exe = findChromium();

/** `?slow` 화면의 iframe 은 부를 때까지 답하지 않는다. 요청이 닿으면 답하는 함수를 준다. */
let asked: (answer: () => void) => void;
const slowFrame = new Promise<() => void>((r) => (asked = r));

/** `/popup?held` 는 부를 때까지 답하지 않는다. */
let held: (answer: () => void) => void;
const heldPopup = new Promise<() => void>((r) => (held = r));

const route: Route = (req, res, u) => {
  if (u.pathname === '/popup' && u.search === '?held') return held(() => html(res, `<input aria-label="팝업">`));
  if (u.pathname === '/frame' && u.search === '?slow') return asked(() => html(res, `<input aria-label="안쪽"> `));
  if (u.searchParams.has('slow')) return html(res, `<iframe src="https://other.example/frame?slow" title="인증"></iframe>`);
  if (u.pathname === '/frame') return html(res, `<input aria-label="안쪽"> `);
  if (u.pathname === '/popup') return html(res, `<input aria-label="팝업">`);
  if (u.pathname === '/next') return html(res, `<p>다음 화면 ${u.searchParams.get('code')} 확인</p>`);
  if (u.pathname === '/card') return html(res, `<input aria-label="카드 번호" autocomplete="cc-number"><input aria-label="CVC" autocomplete="cc-csc" maxlength="3"><input type="password" aria-label="비밀번호" value="keep-password">`);
  return html(
    res,
    `<input aria-label="이미" value="model-typed-before"><input aria-label="이름"><textarea aria-label="메모"></textarea><div contenteditable aria-label="글" style="height:20px"></div>
     <form action="/next"><input aria-label="확인 글자" name="code"><button>제출</button></form>
     <iframe src="https://other.example/frame" title="인증"></iframe>
     <a href="/popup" target="_blank">팝업 열기</a>`,
  );
};

describe.skipIf(!exe)('직접 조작 — 실제 Chromium', () => {
  let chrome: RunningChromium;
  let web: Awaited<ReturnType<typeof startFakeWeb>>;
  let session: BrowserSession;

  beforeAll(async () => {
    web = await startFakeWeb(route);
    chrome = await launchChromium(exe!, web.args);
    // 감시는 켜되 주소 판정은 건너뛴다: 가짜 이름을 실제 DNS 에 묻지 않는다.
    session = await BrowserSession.connect(chrome.cdpUrl, { guard: { allow: () => true }, actionTimeoutMs: 3000 });
  });
  afterAll(async () => {
    await session?.close();
    await chrome?.stop();
    await web?.stop();
  });

  const page = () => (session as unknown as { page: Page }).page;

  // #394: 읽는 사이에 문서가 바뀐 것은 페이지가 멈춘 것이 아니다.
  it('읽는 사이에 iframe 이 다른 프로세스의 문서로 바뀌어도 넘긴다', async () => {
    await page().goto('https://shop.example/?slow', { waitUntil: 'domcontentloaded' });
    const context = page().context();
    const open = context.newCDPSession.bind(context);
    let swapped = false;
    // 프레임 목록을 읽은 직후에 붙잡아 둔 iframe 을 띄운다: 목록의 프레임은 그 자리에 더는 없다.
    const spy = vi.spyOn(context, 'newCDPSession').mockImplementation(async (target) => {
      const cdp = await open(target);
      const send = cdp.send.bind(cdp) as (method: string, params?: object) => Promise<unknown>;
      cdp.send = (async (method: string, params?: object) => {
        const result = await send(method, params);
        if (method === 'Page.getFrameTree' && !swapped) {
          swapped = true;
          (await slowFrame)();
          await page().frameLocator('iframe').getByLabel('안쪽').waitFor();
        }
        return result;
      }) as typeof cdp.send;
      return cdp;
    });
    try {
      await (await session.takeover.start({ onHost: () => {} })).finish();
      expect(swapped).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('iframe 이 같은 출처로 갔다가 다시 다른 출처가 되어도 끝맺고, 거기 친 값을 가린다', async () => {
    await session.open('https://shop.example/');
    await page().waitForLoadState('load');
    const run = await session.takeover.start({ onHost: () => {} });
    const go = (src: string) =>
      page().evaluate(
        (to) =>
          new Promise((resolve) => {
            const frame = document.querySelector('iframe')!;
            frame.onload = resolve;
            frame.src = to;
          }),
        src,
      );
    await go('https://shop.example/frame');
    await go('https://other.example/frame?again');
    await page().frameLocator('iframe').getByLabel('안쪽').pressSequentially('typed-after-swaps');
    await page().frameLocator('iframe').getByLabel('안쪽').press('Tab');
    await go('https://shop.example/frame');
    await run.finish();
    expect(await session.vault.redact('x typed-after-swaps y')).toBe('x •••• y');
  });

  it('조작하며 친 값은 이후의 읽기에 남지 않고 화면 사진이 막히며 앞의 창만 남는다', async () => {
    await session.open('https://shop.example/');
    const hosts: string[] = [];
    const run = await session.takeover.start({ onHost: (h) => hosts.push(h) });
    expect(session.takeover.frontHost()).toBe('shop.example');

    const user = page();
    const typed = { name: 'typed-name-value', memo: 'typed-memo-value', editable: 'typed-editable-value', frame: 'typed-frame-value', popup: 'typed-popup-value', code: 'typed-captcha-code' };
    await user.getByLabel('이름').pressSequentially(typed.name);
    await user.getByLabel('메모').pressSequentially(typed.memo);
    await user.getByLabel('글', { exact: true }).pressSequentially(typed.editable);
    await user.frameLocator('iframe').getByLabel('안쪽').pressSequentially(typed.frame);

    const opened = user.context().waitForEvent('page');
    await user.getByText('팝업 열기').click();
    const popup = await opened;
    await popup.getByLabel('팝업').pressSequentially(typed.popup);
    await popup.close();

    // 제출하고 넘어간 값.
    await user.getByLabel('확인 글자').pressSequentially(typed.code);
    await user.getByText('제출').click();
    await user.waitForURL(/\/next/);
    await run.finish();

    // 도구 결과는 `tools.ts` 가 `vault.redact` 를 거쳐 낸다.
    const read = await session.read();
    const shown = await session.vault.redact(`${read.url} ${read.snapshot}`);
    expect(shown).toContain('다음 화면');
    expect(shown).not.toContain(typed.code);
    for (const value of Object.values(typed)) expect(await session.vault.redact(`x ${value} y`)).toBe('x •••• y');
    expect(await session.vault.redact('model-typed-before')).toBe('model-typed-before');
    // 앞 토막은 가리지 않는다.
    expect(await session.vault.redact('typed-na')).toBe('typed-na');
    await expect(session.screenshot()).rejects.toThrow('화면 사진을 찍지 않는다');
    expect(page().context().pages()).toHaveLength(1);
    expect(hosts).toEqual([]);
  });

  it('끝맺으면 열리는 중인 창도 남지 않는다', async () => {
    await session.open('https://shop.example/');
    const run = await session.takeover.start({ onHost: () => {} });
    await page().evaluate(() => void window.open('/popup?held'));
    const answer = await heldPopup;
    await run.finish();
    const cdp = await page().context().newCDPSession(page());
    const { targetInfos } = await cdp.send('Target.getTargets');
    await cdp.detach();
    answer();
    expect(targetInfos.filter((t) => t.type === 'page').map((t) => new URL(t.url || 'about:blank').pathname)).toEqual(['/']);
    expect((await session.read()).url).toBe('https://shop.example/');
  });

  it('넘기기 전에 카드 번호·CVC 칸을 비우고 비밀번호 칸은 둔다. 화면이 옮겨 가면 출처를 알린다', async () => {
    await session.open('https://pay.example/card');
    const { snapshot } = await session.read();
    const ref = (label: string) => new RegExp(`textbox "${label}"[^\\n]*?\\[ref=(\\w+)\\]`).exec(snapshot)![1]!;
    for (const [label, field, value] of [['카드 번호', 'card_number', '4111111111111111'], ['CVC', 'card_cvc', '123']] as const) {
      const held = await session.vault.hold({ refs: [ref(label)], field, allowPlain: false, sites: null });
      await held.fill(value);
      await held.dispose();
    }
    const hosts: string[] = [];
    const run = await session.takeover.start({ onHost: (h) => hosts.push(h) });
    expect(await page().getByLabel('카드 번호').inputValue()).toBe('');
    expect(await page().getByLabel('CVC').inputValue()).toBe('');
    expect(await page().getByLabel('비밀번호').inputValue()).toBe('keep-password');
    await session.open('https://next.example/next');
    await run.finish();
    expect(hosts).toEqual(['next.example']);
  });
});
