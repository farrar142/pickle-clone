import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findChromium, launchChromium, type RunningChromium } from '../../../packages/computer/tests/chromium.js';
import { devShopOptionsFromEnv, startDevShop } from '../src/devShop.js';

describe('가짜 가게 — 환경 변수', () => {
  it('운영(NODE_ENV=production)에서는 DEV_SHOP_ALLOW=1 없이는 이유를 말하고 거절한다', () => {
    expect(devShopOptionsFromEnv({ NODE_ENV: 'production' })).toEqual({ ok: false, reason: expect.stringContaining('DEV_SHOP_ALLOW=1') });
    expect(devShopOptionsFromEnv({ NODE_ENV: 'production', DEV_SHOP_ALLOW: 'true' }).ok).toBe(false);
  });

  it('기본은 127.0.0.1:8091, 값이 있으면 따른다', () => {
    expect(devShopOptionsFromEnv({})).toEqual({ ok: true, options: { host: '127.0.0.1', port: 8091 } });
    expect(devShopOptionsFromEnv({ NODE_ENV: 'production', DEV_SHOP_ALLOW: '1', DEV_SHOP_HOST: '0.0.0.0', DEV_SHOP_PORT: '9000' })).toEqual({
      ok: true,
      options: { host: '0.0.0.0', port: 9000 },
    });
  });
});

describe('가짜 가게 — 서버', () => {
  let shop: Awaited<ReturnType<typeof startDevShop>>;
  beforeAll(async () => {
    shop = await startDevShop({ port: 0 });
  });
  afterAll(() => shop.close());

  const hits = async () => (await (await fetch(`${shop.url}/__hits`)).json()) as Record<string, number>;

  it('세 쪽을 내고 GET /__hits 가 경로별 횟수를 준다', async () => {
    expect(await hits()).toEqual({ '/': 0, '/cart': 0, '/done': 0 });
    for (const path of ['/', '/cart', '/cart?x=1']) {
      const res = await fetch(shop.url + path);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('시험용 가게 — 실제 주문 아님');
      expect(html).not.toMatch(/<(input|textarea|select|form)\b/);
    }
    expect((await fetch(`${shop.url}/none`)).status).toBe(404);
    expect(await hits()).toEqual({ '/': 1, '/cart': 2, '/done': 0 });
  });

  it('주문 번호는 요청 때마다 새로 만든다', async () => {
    const number = async () => {
      const html = await (await fetch(`${shop.url}/done`)).text();
      expect(html).toContain('주문 완료');
      expect(html).toContain('시험용 가게 — 실제 주문 아님');
      return /data-order-number>([^<]+)</.exec(html)?.[1];
    };
    const [a, b] = [await number(), await number()];
    expect(a).toMatch(/^P-[0-9A-F]{8}$/);
    expect(a).not.toBe(b);
  });
});

const exe = findChromium();

it.runIf(process.env.CI)('CI 에는 시험용 Chromium 이 있다', () => {
  expect(exe).toBeTruthy();
});

describe.skipIf(!exe)('가짜 가게 — 실제 Chromium 에서', () => {
  let shop: Awaited<ReturnType<typeof startDevShop>>;
  // 컨테이너 둘: 브라우저 프로필이 각각 새것이다.
  const chromes: RunningChromium[] = [];
  const browsers: Browser[] = [];
  const pages: Page[] = [];

  beforeAll(async () => {
    shop = await startDevShop({ port: 0 });
    for (let i = 0; i < 2; i++) {
      const chrome = await launchChromium(exe!);
      chromes.push(chrome);
      const browser = await chromium.connectOverCDP(chrome.cdpUrl);
      browsers.push(browser);
      pages.push(browser.contexts()[0]!.pages()[0]!);
    }
  });
  afterAll(async () => {
    for (const b of browsers) await b.close().catch(() => {});
    for (const c of chromes) await c.stop();
    await shop?.close();
  });

  it('담기 → 장바구니 → 주문하기 → 주문 완료, 새 컨테이너에서는 장바구니가 비어 있다', async () => {
    const [first, second] = pages as [Page, Page];
    await first.goto(`${shop.url}/`);
    expect(await first.getByRole('button', { name: '장바구니 담기' }).count()).toBe(3);
    const cookie = first.getByRole('article', { name: '쿠키 세트' }).getByRole('button', { name: '장바구니 담기' });
    await cookie.click();
    await cookie.click();
    await first.getByRole('link', { name: '장바구니 (2)' }).click();
    await first.getByRole('listitem').filter({ hasText: '쿠키 세트 × 2' }).waitFor();
    expect(await first.locator('[data-total]').textContent()).toBe('24,000원');

    await second.goto(`${shop.url}/cart`);
    await second.getByText('장바구니가 비어 있어요').waitFor();
    expect(await second.getByRole('button', { name: '주문하기' }).isDisabled()).toBe(true);

    await first.getByRole('button', { name: '주문하기' }).click();
    await first.getByRole('heading', { name: '주문 완료' }).waitFor();
    await first.goto(`${shop.url}/cart`);
    await first.getByText('장바구니가 비어 있어요').waitFor();
  });
});
