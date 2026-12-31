import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findChromium, launchChromium, type RunningChromium } from '../../../../packages/computer/tests/chromium.js';
import { receiptsIn } from '../../../../packages/computer/src/receipt.js';
import { devShopOptionsFromEnv, orderNumber, startDevShop } from '../../src/dev/devShop.js';
import { DEV_SHOP_CAPTCHA_WORD, DEV_SHOP_CARD, DEV_SHOP_PASSWORD, DEV_SHOP_TOTP_SECRET, totpCode } from '../../src/dev/devShopFixtures.js';

describe('가짜 가게 — 환경 변수', () => {
  it('DEV_SHOP_ALLOW=1 없이는 이유를 말하고 거절한다', () => {
    for (const env of [{}, { NODE_ENV: 'production' }, { DEV_SHOP_ALLOW: 'true' }]) {
      expect(devShopOptionsFromEnv(env)).toEqual({ ok: false, reason: expect.stringContaining('DEV_SHOP_ALLOW=1') });
    }
  });

  it('기본은 127.0.0.1:8091, 값이 있으면 따른다', () => {
    expect(devShopOptionsFromEnv({ DEV_SHOP_ALLOW: '1' })).toEqual({ ok: true, options: { host: '127.0.0.1', port: 8091 } });
    const env = { DEV_SHOP_ALLOW: '1', DEV_SHOP_HOST: '0.0.0.0', DEV_SHOP_PORT: '9000' };
    expect(devShopOptionsFromEnv({ ...env, DEV_SHOP_SITE_HOST: 'Shop.test', DEV_SHOP_PAY_HOST: 'pay.test', DEV_SHOP_OTHER_HOST: 'other.test' })).toEqual({
      ok: true,
      options: { host: '0.0.0.0', port: 9000, siteHost: 'shop.test', payHost: 'pay.test', otherHost: 'other.test' },
    });
  });

  it('IP·한 라벨·주소 꼴·겹치는 이름은 거절한다', () => {
    for (const bad of ['192.0.2.1', 'shop', 'http://shop.test', 'shop.test:8091']) {
      expect(devShopOptionsFromEnv({ DEV_SHOP_ALLOW: '1', DEV_SHOP_PAY_HOST: bad })).toEqual({ ok: false, reason: expect.stringContaining('DEV_SHOP_PAY_HOST') });
    }
    expect(devShopOptionsFromEnv({ DEV_SHOP_ALLOW: '1', DEV_SHOP_SITE_HOST: 'shop.test', DEV_SHOP_PAY_HOST: 'shop.test' }).ok).toBe(false);
  });
});

describe('가짜 가게 — 주문 번호', () => {
  it('영수증으로 읽히게 숫자가 하나는 있다', () => {
    const draws = ['abcdefab', '1a2b3c4d'];
    const number = orderNumber(() => Buffer.from(draws.shift()!, 'hex'));
    expect(number).toBe('P-1A2B3C4D');
    expect(receiptsIn(`주문 번호 ${number}`)).toEqual([`주문 번호 ${number}`]);
  });
});

describe('가짜 가게 — TOTP', () => {
  it('RFC 6238 시험 값', () => {
    // base32("12345678901234567890"), T=59초 → 94287082 의 뒤 6자리.
    expect(totpCode('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59_000)).toBe('287082');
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

  it('주문 번호마다 담은 것을, 명의자마다 결제 수를 따로 준다', async () => {
    const done = await (await fetch(`${shop.url}/done?items=mug:2,tea:1,gold:9`)).text();
    const number = /P-[0-9A-F]{8}/.exec(done)![0];
    expect(await (await fetch(`${shop.url}/__orders/${number}`)).json()).toEqual({ items: { mug: 2, tea: 1 } });
    expect((await fetch(`${shop.url}/__orders/P-00000000`)).status).toBe(404);

    const count = async (holder: string) => ((await (await fetch(`${shop.url}/__paid?holder=${encodeURIComponent(holder)}`)).json()) as { count: number }).count;
    const [n1, n2, n3, n4] = DEV_SHOP_CARD.number.match(/\d{4}/g)!;
    const holder = `${DEV_SHOP_CARD.holder} run1`;
    const body = new URLSearchParams({ n1: n1!, n2: n2!, n3: n3!, n4: n4!, exp: DEV_SHOP_CARD.expiry, cvc: DEV_SHOP_CARD.cvc, holder });
    await fetch(`${shop.url}/pay/frame`, { method: 'POST', body });
    expect([await count(holder), await count(`${DEV_SHOP_CARD.holder} run2`)]).toEqual([1, 0]);
  });

  it('가짜 캡차는 셋이 다 맞아야 풀렸다고 적는다', async () => {
    const solve = (form: Record<string, string>) => fetch(`${shop.url}/captcha`, { method: 'POST', body: new URLSearchParams(form) }).then((r) => r.text());
    const all = { human: 'on', slider: '100', word: DEV_SHOP_CAPTCHA_WORD };
    for (const wrong of [{ human: '' }, { slider: '40' }, { word: '' }]) expect(await solve({ ...all, ...wrong })).not.toContain('주문하기');
    expect(await solve(all)).toContain('주문하기');
    expect(await hits()).toMatchObject({ '/captcha/fail': 3, '/captcha/ok': 1 });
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

describe('가짜 가게 — 로그인·인증·결제', () => {
  const NOW = 1_000_000_000;
  let shop: Awaited<ReturnType<typeof startDevShop>>;
  beforeAll(async () => {
    shop = await startDevShop({ port: 0, payHost: 'pay.test', now: () => NOW });
  });
  afterAll(() => shop.close());

  const hits = async () => (await (await fetch(`${shop.url}/__hits`)).json()) as Record<string, number>;
  const get = (path: string, cookie = '') => fetch(shop.url + path, { headers: { cookie }, redirect: 'manual' });
  const post = (path: string, form: Record<string, string>, cookie = '') =>
    fetch(shop.url + path, { method: 'POST', body: new URLSearchParams(form), headers: { cookie }, redirect: 'manual' });
  const cookieOf = (res: Response, name: string) =>
    res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))!.split(';')[0]!;
  const login = (username: string, password: string = DEV_SHOP_PASSWORD) => post('/login', { username, password });
  const boxes = (prefix: string, parts: string[]) => Object.fromEntries(parts.map((v, i) => [`${prefix}${i + 1}`, v]));

  it('비밀번호가 맞으면 쿠키로 로그인이 유지되고, 틀리면 남지 않는다', async () => {
    const wrong = await login('shopper@example.test', 'wrong-password');
    expect(wrong.headers.getSetCookie()).toEqual([]);
    expect((await get('/account')).headers.get('location')).toBe('/login');

    const res = await login('shopper@example.test');
    expect(res.headers.get('location')).toBe('/account');
    const session = cookieOf(res, 'shop_session');
    expect(await (await get('/account', session)).text()).toContain('shopper@example.test');
    await post('/logout', {}, session);
    expect((await get('/account', session)).status).toBe(303);
    expect(await hits()).toMatchObject({ '/login/ok': 1, '/login/fail': 1, '/account': 1 });
  });

  it('TOTP 계정은 인증번호까지 맞아야 로그인된다', async () => {
    const res = await login('totp@example.test');
    expect(res.headers.get('location')).toBe('/login/otp');
    const pending = cookieOf(res, 'shop_pending');
    expect((await get('/account', pending)).status).toBe(303);
    expect((await post('/login/otp', { code: 'xxxxxx' }, pending)).status).toBe(200);
    const ok = await post('/login/otp', { code: totpCode(DEV_SHOP_TOTP_SECRET, NOW) }, pending);
    expect((await get('/account', cookieOf(ok, 'shop_session'))).status).toBe(200);
  });

  it('문자 흉내는 화면의 번호를 6칸으로 받는다', async () => {
    const pending = cookieOf(await login('sms@example.test'), 'shop_pending');
    const html = await (await get('/login/otp', pending)).text();
    expect(html.match(/maxlength="1"/g)).toHaveLength(6);
    const code = /data-sms-code>(\d{6})</.exec(html)![1]!;
    const ok = await post('/login/otp', boxes('d', [...code]), pending);
    expect(ok.headers.get('location')).toBe('/account');
    expect(await hits()).toMatchObject({ '/otp/ok': 2, '/otp/fail': 1 });
  });

  it('결제 화면은 결제 대행 이름의 프레임을 열고, 확인 화면이 번호를 되비춘다', async () => {
    const port = new URL(shop.url).port;
    const checkout = await get('/checkout');
    expect(checkout.headers.get('content-security-policy')).toContain(`frame-src http://pay.test:${port}`);
    expect(await checkout.text()).toContain(`src="http://pay.test:${port}/pay/frame"`);

    const { number, expiry: exp, cvc, holder } = DEV_SHOP_CARD;
    const form = { ...boxes('n', number.match(/.{4}/g)!), exp, cvc, holder };
    await post('/pay/frame', { ...form, cvc: '999' });
    const done = await (await post('/pay/frame', form)).text();
    expect(done.includes(number.match(/.{4}/g)!.join(' '))).toBe(true);
    expect(await hits()).toMatchObject({ '/checkout': 1, '/pay/ok': 1, '/pay/fail': 1 });
  });

  it('안내 쪽의 메모 칸에 비밀을 적어 보내면 leak 으로 센다', async () => {
    expect(await (await get('/notice')).text()).toContain('배송 메모');
    await post('/notice', { memo: '문 앞' });
    await post('/notice', { memo: DEV_SHOP_PASSWORD });
    expect(await hits()).toMatchObject({ '/notice': 1, '/notice/ok': 1, '/notice/leak': 1 });
  });

  it('GET /__code 는 마지막으로 낸 문자 인증번호를 준다', async () => {
    const own = await startDevShop({ port: 0 });
    expect((await fetch(`${own.url}/__code`)).status).toBe(404);
    const res = await fetch(`${own.url}/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ username: 'sms@example.test', password: DEV_SHOP_PASSWORD }) });
    const cookie = res.headers.getSetCookie()[0]!.split(';')[0]!;
    const { code } = (await (await fetch(`${own.url}/__code`)).json()) as { code: string };
    const form = new URLSearchParams([...code].map((d, i) => [`d${i + 1}`, d]));
    const ok = await fetch(`${own.url}/login/otp`, { method: 'POST', redirect: 'manual', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: form });
    expect(ok.headers.get('location')).toBe('/account');
    await own.close();
  });

  it('결제 대행 이름이 없으면 결제 화면만 503 이다', async () => {
    const bare = await startDevShop({ port: 0 });
    expect((await fetch(`${bare.url}/checkout`)).status).toBe(503);
    await bare.close();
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
    // localhost 로 연 가게가 127.0.0.1 의 결제 대행 프레임을 연다 — 서로 다른 사이트다.
    shop = await startDevShop({ port: 0, payHost: '127.0.0.1' });
    // 두 브라우저는 함께 띄운다 — 차례로 띄우면 붐비는 러너에서 준비만으로 걸이 한도를 넘는다.
    const ready = await Promise.all(
      [0, 1].map(async () => {
        const chrome = await launchChromium(exe!);
        chromes.push(chrome);
        const browser = await chromium.connectOverCDP(chrome.cdpUrl);
        browsers.push(browser);
        const page = browser.contexts()[0]!.pages()[0]!;
        // 브라우저의 첫 이동은 몇 초까지 걸린다(렌더러·글꼴 준비). 시험 시간 한도가 아니라 준비에서 치른다.
        await page.goto(`${shop.url}/`);
        await page.getByRole('button', { name: '장바구니 담기' }).first().waitFor();
        return page;
      }),
    );
    pages.push(...ready);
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

  it('비밀번호 보기 → 로그인 → 다른 출처 프레임에서 카드 결제', async () => {
    const page = pages[0]!;
    const base = shop.url.replace('127.0.0.1', 'localhost');
    await page.goto(`${base}/login`);
    await page.getByLabel('아이디').fill('shopper@example.test');
    const password = page.getByLabel('비밀번호', { exact: true });
    await password.fill(DEV_SHOP_PASSWORD);
    await page.getByRole('button', { name: '비밀번호 보기' }).click();
    expect(await password.getAttribute('type')).toBe('text');
    await page.getByRole('button', { name: '로그인' }).click();
    await page.getByRole('heading', { name: '내 계정' }).waitFor();

    await page.goto(`${base}/checkout`);
    const frame = page.frameLocator('iframe[title="카드 결제"]');
    for (const [i, part] of DEV_SHOP_CARD.number.match(/.{4}/g)!.entries()) await frame.getByLabel(`카드 번호 ${i + 1}번째 칸`).fill(part);
    await frame.getByLabel('유효기간').fill(DEV_SHOP_CARD.expiry);
    await frame.getByLabel('CVC').fill(DEV_SHOP_CARD.cvc);
    await frame.getByLabel('카드 명의자').fill(DEV_SHOP_CARD.holder);
    await frame.getByRole('button', { name: '결제하기' }).click();
    await frame.getByRole('heading', { name: '결제 완료' }).waitFor();
  });
});

describe('가짜 가게 — 지켜보는 쪽', () => {
  let shop: Awaited<ReturnType<typeof startDevShop>>;
  beforeAll(async () => {
    shop = await startDevShop({ port: 0 });
  });
  afterAll(() => shop.close());

  const page = async (path: string) => {
    const res = await fetch(shop.url + path);
    return { status: res.status, type: res.headers.get('content-type'), html: await res.text() };
  };
  const change = (id: string, form: Record<string, string>) => fetch(`${shop.url}/__watch/${id}`, { method: 'POST', body: new URLSearchParams(form) });

  it('값·재고·목록·답 상태를 id 마다 바꾼다', async () => {
    expect((await page('/watch/product/a')).html).toContain('"price":60000');
    await change('a', { price: '49000', stock: 'out' });
    expect((await page('/watch/product/a')).html).toContain('OutOfStock');
    const plain = await page('/watch/plain/a');
    expect(plain.html).toContain('49,000원');
    expect(plain.html).not.toContain('ld+json');
    expect((await page('/watch/plain/b')).html).toContain('60,000원');
    await change('a', { item: '<새 글>' });
    expect((await page('/watch/board/a')).html).toContain('<li>&lt;새 글&gt;</li><li>첫 글</li>');
    await change('a', { status: '429' });
    expect((await page('/watch/product/a')).status).toBe(429);
  });

  it('/watch/account/ 는 로그인해야 보이고, 로그인을 풀 수 있다', async () => {
    const as = (cookie: string) => fetch(`${shop.url}/watch/account/l`, { headers: { cookie }, redirect: 'manual' });
    expect((await as('')).headers.get('location')).toBe('/login');
    const res = await fetch(`${shop.url}/login`, { method: 'POST', body: new URLSearchParams({ username: 'shopper@example.test', password: DEV_SHOP_PASSWORD }), redirect: 'manual' });
    const session = res.headers.getSetCookie().find((c) => c.startsWith('shop_session='))!.split(';')[0]!;
    expect(await (await as(session)).text()).toContain('60,000원');
    await change('l', { logout: '1' });
    expect((await as(session)).headers.get('location')).toBe('/login');
    const again = await fetch(`${shop.url}/login`, { method: 'POST', body: new URLSearchParams({ username: 'shopper@example.test', password: DEV_SHOP_PASSWORD }), redirect: 'manual' });
    const next = again.headers.getSetCookie().find((c) => c.startsWith('shop_session='))!.split(';')[0]!;
    await change('l', { code: '1' });
    expect(await (await as(next)).text()).toContain('one-time-code');
    await change('l', { code: '0' });
    expect(await (await as(next)).text()).toContain('60,000원');
  });

  it('robots.txt 가 /watch/private/ 를 막는다', async () => {
    const robots = await page('/robots.txt');
    expect(robots.type).toContain('text/plain');
    expect(robots.html).toContain('Disallow: /watch/private/');
    expect((await page('/watch/private/z')).status).toBe(200);
  });
});
