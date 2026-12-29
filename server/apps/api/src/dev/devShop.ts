import { randomBytes, randomInt } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP, type AddressInfo } from 'node:net';
import { DEV_SHOP_ACCOUNTS, DEV_SHOP_CAPTCHA_WORD, DEV_SHOP_CARD, DEV_SHOP_PASSWORD, DEV_SHOP_TOTP_SECRET, totpCode } from './devShopFixtures.js';

export interface DevShopOptions {
  port: number;
  host?: string;
  /** 가게를 부르는 이름. */
  siteHost?: string;
  /** 결제 대행 프레임을 부르는 이름. 없으면 결제 화면만 503 이다. */
  payHost?: string;
  /** 같은 결제 프레임을 여는 다른 가게의 이름. */
  otherHost?: string;
  /** e2e 가 뒤져 찾을 수 있게 흔하지 않은 CVC 로 바꾼다. */
  cardCvc?: string;
  /** 결제 프레임의 답(화면·결제)을 이만큼 늦춘다 — 느린 가게를 흉내 낸다. */
  payDelayMs?: number;
  /** TOTP 를 확인하는 시각. */
  now?: () => number;
}

export type DevShopEnvResult = { ok: true; options: DevShopOptions } | { ok: false; reason: string };

const NAMES = { DEV_SHOP_SITE_HOST: 'siteHost', DEV_SHOP_PAY_HOST: 'payHost', DEV_SHOP_OTHER_HOST: 'otherHost' } as const;

/** 라벨 둘 이상의 이름. IP 와 주소 꼴(스킴·포트·경로)은 사이트가 될 수 없다. */
const isSiteName = (v: string) => !isIP(v) && /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(v);

/** devShopMain 이 읽는 env 를 옵션으로 바꾼다. DEV_SHOP_ALLOW=1 이 있을 때만 뜬다. */
export function devShopOptionsFromEnv(env: NodeJS.ProcessEnv): DevShopEnvResult {
  if (env.DEV_SHOP_ALLOW !== '1') {
    return { ok: false, reason: '개발용 가짜 가게는 DEV_SHOP_ALLOW=1 이 있어야 뜬다(운영에 올리지 않는다)' };
  }
  const options: DevShopOptions = { host: env.DEV_SHOP_HOST || '127.0.0.1', port: Number(env.DEV_SHOP_PORT || 8091) };
  const seen = new Set<string>();
  for (const [key, field] of Object.entries(NAMES)) {
    const value = env[key]?.toLowerCase();
    if (!value) continue;
    if (!isSiteName(value)) return { ok: false, reason: `${key} 는 라벨 둘 이상의 호스트 이름이어야 한다(IP·포트·스킴 없이)` };
    if (seen.has(value)) return { ok: false, reason: `${key} 가 다른 가짜 가게 이름과 같다` };
    seen.add(value);
    options[field] = value;
  }
  return { ok: true, options };
}

// src/ 와 dist/ 어느 쪽에서 돌아도 같은 자리다.
const file = (name: string) => readFileSync(new URL(`../../dev-shop/${name}`, import.meta.url), 'utf8');

const HTML = 'text/html; charset=utf-8';
const CSP = "default-src 'self'";
const SESSION = 'shop_session';
const PENDING = 'shop_pending';

const cookies = (req: IncomingMessage) => new Map((req.headers.cookie ?? '').split(';').map((c) => c.trim().split('=', 2) as [string, string]));
const setCookie = (name: string, value: string, maxAge: number) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`;

async function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > 4096) return null;
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

const escape = (text: string) => text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
const error = (message: string) => `<p class="error" role="alert">${message}</p>`;
const fill = (template: string, values: Record<string, string>) => template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? '');

/**
 * 허락·비밀 흐름을 실제 사이트 없이 시험하는 가짜 가게(개발·스테이징 전용). 결제도 외부 요청도 없고 장바구니는 브라우저에만 있다.
 * 로그인 세션은 프로세스 메모리에 있다. 받은 값은 어디에도 적지 않는다.
 * 지켜보기(명세 11 §9)가 볼 쪽은 `/watch/product/{id}`(구조화 데이터)·`/watch/plain/{id}`(글뿐)·`/watch/board/{id}`(글 목록)이고,
 * `POST /__watch/{id}` 로 값(`price`)·재고(`stock=in|out`)·새 글(`item`)·답 상태(`status`)를 바꾼다. `/watch/private/` 는 robots.txt 가 막는다.
 * `/watch/account/{id}` 는 로그인해야 보이고, `logout=1` 을 보내면 그 쪽에서 지금의 로그인이 풀리고, `code=1` 이면 로그인한 뒤에도 인증번호 화면이 나온다(`code=0` 으로 푼다).
 * `GET /__hits` 는 쪽마다 받은 요청 횟수와 `…/ok`·`…/fail` 결과 횟수다 — 시험이 「주문 완료까지 갔는가」를 이것으로 본다.
 */
/** `P-` + 16진수 대문자 8자리. */
export function orderNumber(random: () => Buffer = () => randomBytes(4)): string {
  let hex: string;
  do hex = random().toString('hex').toUpperCase();
  // 영수증을 찾는 쪽은 숫자가 하나는 있어야 번호로 본다.
  while (!/\d/.test(hex));
  return `P-${hex}`;
}

export async function startDevShop(o: DevShopOptions) {
  const pages = new Map([
    ['/', file('index.html')],
    ['/cart', file('cart.html')],
    ['/done', file('done.html')],
  ]);
  const views = Object.fromEntries(
    ['login', 'otp-totp', 'otp-sms', 'account', 'checkout', 'notice', 'pay-frame', 'pay-done', 'captcha', 'captcha-done'].map((name) => [name, file(`${name}.html`)]),
  );
  const assets = new Map([
    ['/shop.css', { type: 'text/css; charset=utf-8', body: file('shop.css') }],
    ['/shop.js', { type: 'text/javascript; charset=utf-8', body: file('shop.js') }],
    ['/captcha.js', { type: 'text/javascript; charset=utf-8', body: file('captcha.js') }],
  ]);
  const hits: Record<string, number> = Object.fromEntries([...pages.keys()].map((path) => [path, 0]));
  const count = (key: string) => {
    hits[key] = (hits[key] ?? 0) + 1;
  };
  const sessions = new Map<string, string>();
  /** 주문 번호마다 담은 것, 카드 명의자마다 결제 수. 여럿이 같이 쓰는 가게에서 제 것만 세는 시험용이다. */
  const orders = new Map<string, Record<string, number>>();
  const paid = new Map<string, number>();
  const keep = <V>(map: Map<string, V>, key: string, value: V) => {
    map.set(key, value);
    if (map.size > 1000) map.delete(map.keys().next().value!);
  };
  const pending = new Map<string, { username: string; smsCode: string }>();
  const now = o.now ?? Date.now;
  /** 지켜보는 상품·게시판. 시험마다 다른 id 를 쓴다. */
  const watched = new Map<string, { price: number; inStock: boolean; items: string[]; status: number; loggedOut?: Set<string>; code?: boolean }>();
  const watchedOf = (id: string) => {
    const found = watched.get(id) ?? { price: 60_000, inStock: true, items: ['첫 글'], status: 200 };
    keep(watched, id, found);
    return found;
  };
  /** 시험하는 사람이 문자 흉내의 번호를 볼 수 있게 마지막으로 낸 것을 둔다. */
  let lastCode: string | null = null;

  const send = (res: ServerResponse, status: number, type: string, body: string, headers: Record<string, string | string[]> = {}) => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'content-security-policy': CSP, ...headers });
    res.end(body);
  };
  const view = (res: ServerResponse, name: string, values: Record<string, string> = {}, headers: Record<string, string> = {}) =>
    send(res, 200, HTML, fill(views[name]!, values), headers);
  const redirect = (res: ServerResponse, location: string, setCookies: string[] = []) =>
    send(res, 303, HTML, '', { location, 'set-cookie': setCookies });

  const signIn = (res: ServerResponse, username: string) => {
    const token = randomBytes(16).toString('hex');
    sessions.set(token, username);
    redirect(res, '/account', [setCookie(SESSION, token, 30 * 24 * 60 * 60), setCookie(PENDING, '', 0)]);
  };
  const otp = (res: ServerResponse, p: { username: string; smsCode: string }, message = '') =>
    view(res, DEV_SHOP_ACCOUNTS[p.username as keyof typeof DEV_SHOP_ACCOUNTS] === 'sms' ? 'otp-sms' : 'otp-totp', { error: message, smsCode: p.smsCode });

  function watch(req: IncomingMessage, res: ServerResponse, kind: string, id: string) {
    const w = watchedOf(id);
    count(`/watch/${kind}`);
    const token = cookies(req).get(SESSION) ?? '';
    if (kind === 'account' && (!sessions.has(token) || w.loggedOut?.has(token))) return redirect(res, '/login');
    if (w.status !== 200) return send(res, w.status, HTML, '');
    if (kind === 'account' && w.code) return view(res, 'otp-sms', { smsCode: '000000', error: '' });
    const won = `${w.price.toLocaleString('ko-KR')}원`;
    const stock = w.inStock ? '구매 가능' : '품절';
    if (kind === 'board') {
      return send(res, 200, HTML, `<!doctype html><head><title>게시판</title></head><main><h1>공지</h1><ul>${w.items.map((t) => `<li>${escape(t)}</li>`).join('')}</ul></main>`);
    }
    const data =
      kind === 'product'
        ? `<script type="application/ld+json">${JSON.stringify({ '@type': 'Product', name: '머그', offers: { price: w.price, priceCurrency: 'KRW', availability: `https://schema.org/${w.inStock ? 'InStock' : 'OutOfStock'}` } })}</script>`
        : '';
    send(res, 200, HTML, `<!doctype html><title>상품</title>${data}<main><h1>머그</h1><p>${won}</p><p>${stock}</p></main>`);
  }

  function change(res: ServerResponse, id: string, form: URLSearchParams) {
    const w = watchedOf(id);
    const price = Number(form.get('price'));
    if (price > 0) w.price = price;
    if (form.has('stock')) w.inStock = form.get('stock') === 'in';
    const item = form.get('item');
    if (item) w.items = [item.slice(0, 200), ...w.items].slice(0, 20);
    const status = Number(form.get('status'));
    if (status >= 200 && status < 600) w.status = status;
    if (form.get('logout') === '1') w.loggedOut = new Set(sessions.keys());
    if (form.has('code')) w.code = form.get('code') === '1';
    send(res, 200, 'application/json', JSON.stringify({ price: w.price, inStock: w.inStock, items: w.items, status: w.status }));
  }

  function get(req: IncomingMessage, res: ServerResponse, path: string) {
    if (path === '/robots.txt') return send(res, 200, 'text/plain; charset=utf-8', 'User-agent: *\nDisallow: /watch/private/\n');
    const watching = /^\/watch\/(product|plain|board|private|account)\/([\w-]{1,64})$/.exec(path);
    if (watching) return watch(req, res, watching[1]!, watching[2]!);
    if (path === '/login') {
      count(path);
      return view(res, 'login');
    }
    if (path === '/login/otp') {
      const p = pending.get(cookies(req).get(PENDING) ?? '');
      if (!p) return redirect(res, '/login');
      count(path);
      return otp(res, p);
    }
    if (path === '/account') {
      const token = cookies(req).get(SESSION) ?? '';
      const username = sessions.get(token);
      if (!username) return redirect(res, '/login');
      count(path);
      return view(res, 'account', { username, keep: `keep-${token}` });
    }
    if (path === '/checkout') {
      if (!o.payHost) return send(res, 503, HTML, error('DEV_SHOP_PAY_HOST 가 없다'));
      count(path);
      // 결제 대행은 같은 서버를 다른 이름으로 부른 것이다. 포트는 가게를 연 주소의 것을 따른다.
      const port = /:(\d+)$/.exec(req.headers.host ?? '')?.[1];
      const origin = `http://${o.payHost}${port ? `:${port}` : ''}`;
      return view(res, 'checkout', { payFrame: `${origin}/pay/frame` }, { 'content-security-policy': `${CSP}; frame-src ${origin}` });
    }
    if (path === '/captcha') {
      count(path);
      return view(res, 'captcha', { word: DEV_SHOP_CAPTCHA_WORD });
    }
    if (path === '/notice') {
      count(path);
      return view(res, 'notice');
    }
    if (path === '/pay/frame') {
      count(path);
      return view(res, 'pay-frame');
    }
    send(res, 404, HTML, '');
  }

  function post(req: IncomingMessage, res: ServerResponse, path: string, form: URLSearchParams) {
    const watching = /^\/__watch\/([\w-]{1,64})$/.exec(path);
    if (watching) return change(res, watching[1]!, form);
    if (path === '/login') {
      const username = form.get('username') ?? '';
      if (!Object.hasOwn(DEV_SHOP_ACCOUNTS, username) || form.get('password') !== DEV_SHOP_PASSWORD) {
        count('/login/fail');
        return view(res, 'login', { error: error('아이디 또는 비밀번호가 맞지 않아요') });
      }
      count('/login/ok');
      if (DEV_SHOP_ACCOUNTS[username as keyof typeof DEV_SHOP_ACCOUNTS] === 'none') return signIn(res, username);
      const token = randomBytes(16).toString('hex');
      const smsCode = String(randomInt(1_000_000)).padStart(6, '0');
      pending.set(token, { username, smsCode });
      if (DEV_SHOP_ACCOUNTS[username as keyof typeof DEV_SHOP_ACCOUNTS] === 'sms') lastCode = smsCode;
      return redirect(res, '/login/otp', [setCookie(PENDING, token, 600)]);
    }
    if (path === '/login/otp') {
      const token = cookies(req).get(PENDING) ?? '';
      const p = pending.get(token);
      if (!p) return redirect(res, '/login');
      const sms = DEV_SHOP_ACCOUNTS[p.username as keyof typeof DEV_SHOP_ACCOUNTS] === 'sms';
      const code = sms ? [1, 2, 3, 4, 5, 6].map((i) => form.get(`d${i}`) ?? '').join('') : form.get('code');
      // TOTP 는 앞뒤 한 칸(30초)의 어긋남을 받는다.
      const ok = sms ? code === p.smsCode : [-30_000, 0, 30_000].some((d) => code === totpCode(DEV_SHOP_TOTP_SECRET, now() + d));
      if (!ok) {
        count('/otp/fail');
        return otp(res, p, error('인증번호가 맞지 않아요'));
      }
      count('/otp/ok');
      pending.delete(token);
      return signIn(res, p.username);
    }
    if (path === '/logout') {
      sessions.delete(cookies(req).get(SESSION) ?? '');
      return redirect(res, '/login', [setCookie(SESSION, '', 0)]);
    }
    if (path === '/pay/frame') {
      const number = [1, 2, 3, 4].map((i) => form.get(`n${i}`) ?? '').join('');
      const ok =
        number === DEV_SHOP_CARD.number &&
        form.get('exp') === DEV_SHOP_CARD.expiry &&
        form.get('cvc') === (o.cardCvc ?? DEV_SHOP_CARD.cvc) &&
        // 시험마다 명의자 뒤에 표시를 붙여 제 결제만 센다.
        (form.get('holder') === DEV_SHOP_CARD.holder || (form.get('holder') ?? '').startsWith(`${DEV_SHOP_CARD.holder} `));
      if (!ok) {
        count('/pay/fail');
        return view(res, 'pay-frame', { error: error('카드 정보가 맞지 않아요') });
      }
      count('/pay/ok');
      const holder = form.get('holder')!.slice(0, 60);
      keep(paid, holder, (paid.get(holder) ?? 0) + 1);
      // 번호를 되비추는 확인 화면 — 값 가리기를 시험한다.
      return view(res, 'pay-done', { cardNumber: number.replace(/(\d{4})(?=\d)/g, '$1 ') });
    }
    if (path === '/captcha') {
      const ok = form.get('human') === 'on' && form.get('slider') === '100' && form.get('word')?.trim() === DEV_SHOP_CAPTCHA_WORD;
      if (!ok) {
        count('/captcha/fail');
        return view(res, 'captcha', { word: DEV_SHOP_CAPTCHA_WORD, error: error('다시 풀어 주세요') });
      }
      count('/captcha/ok');
      return view(res, 'captcha-done');
    }
    if (path === '/notice') {
      const memo = (form.get('memo') ?? '').replace(/[ -]/g, '');
      const leaked = [DEV_SHOP_PASSWORD.replace(/-/g, ''), DEV_SHOP_CARD.number].some((secret) => memo.includes(secret));
      count(leaked ? '/notice/leak' : '/notice/ok');
      return view(res, 'notice', { result: '<p role="status">보냈어요</p>' });
    }
    send(res, 405, HTML, '');
  }

  const server: Server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?', 1)[0]!;
    if (path === '/pay/frame' && o.payDelayMs) setTimeout(() => handle(req, res, path), o.payDelayMs);
    else handle(req, res, path);
  });

  function handle(req: IncomingMessage, res: ServerResponse, path: string) {
    if (req.method === 'POST') {
      readForm(req).then(
        (form) => (form ? post(req, res, path, form) : send(res, 413, HTML, '')),
        () => res.destroy(),
      );
      return;
    }
    if (req.method !== 'GET') return send(res, 405, HTML, '');
    if (path === '/__hits') return send(res, 200, 'application/json', JSON.stringify(hits));
    if (path === '/__code') return send(res, lastCode ? 200 : 404, 'application/json', JSON.stringify({ code: lastCode }));
    const query = new URL(req.url ?? '/', 'http://shop').searchParams;
    if (path === '/__paid') return send(res, 200, 'application/json', JSON.stringify({ count: paid.get(query.get('holder') ?? '') ?? 0 }));
    if (path.startsWith('/__orders/')) {
      const items = orders.get(path.slice('/__orders/'.length));
      return send(res, items ? 200 : 404, 'application/json', JSON.stringify({ items: items ?? null }));
    }
    const page = pages.get(path);
    if (page !== undefined) {
      count(path);
      return send(res, 200, HTML, page.replace('{{orderNumber}}', () => {
        const number = orderNumber();
        const items = [...(query.get('items') ?? '').matchAll(/(cookie|tea|mug):(\d{1,3})/g)];
        keep(orders, number, Object.fromEntries(items.map((m) => [m[1]!, Number(m[2])])));
        return number;
      }));
    }
    const asset = assets.get(path);
    if (asset) return send(res, 200, asset.type, asset.body);
    get(req, res, path);
  }

  const host = o.host ?? '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, host, resolve);
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`,
    /** 시험이 쿠키 값이 어디에도 남지 않았는지 뒤질 때 쓴다. */
    sessions: () => [...sessions.keys()],
    close: () =>
      new Promise<void>((r) => {
        server.close(() => r());
        server.closeAllConnections();
      }),
  };
}
