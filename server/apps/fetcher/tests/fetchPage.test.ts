import type { IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { fetchPage, MAX_BYTES, type FetchDeps } from '../src/fetchPage.js';
import { HostRate } from '../src/rate.js';

type Page = { status?: number; headers?: Record<string, string>; body?: string | Buffer };
const PUBLIC = '93.184.216.34';

function setup(pages: Record<string, Page>, names: Record<string, string[]> = {}, allowHosts: string[] = []) {
  const sent: { url: string; address: string; headers: Record<string, string> }[] = [];
  let now = 0;
  const abort = new AbortController();
  const deps: FetchDeps = {
    resolve: async (name) => names[name] ?? [PUBLIC],
    transport: async (url, address, headers) => {
      sent.push({ url: url.href, address, headers });
      const page = pages[url.href] ?? { status: 404 };
      return Object.assign(Readable.from([Buffer.from(page.body ?? '')]), {
        statusCode: page.status ?? 200,
        headers: { 'content-type': 'text/html; charset=utf-8', ...page.headers },
      }) as unknown as IncomingMessage;
    },
    rate: new HostRate(() => now),
    deadline: () => abort.signal,
    now: () => now,
    allowHosts: new Set(allowHosts),
  };
  return { deps, sent, abort, tick: (ms: number) => (now += ms), get: (url: string, client = 'a') => fetchPage({ url, client }, deps) };
}

const reason = (r: Awaited<ReturnType<typeof fetchPage>>) => (r.ok ? `status ${r.status}` : r.reason);

describe('페이지 받기', () => {
  it('확인한 주소로 보내고 쿠키·인증 머리글이 없다', async () => {
    const t = setup({ 'https://shop.example.com/a': { body: '<p>12,000원</p>' } });
    await expect(t.get('https://shop.example.com/a')).resolves.toEqual({
      ok: true,
      status: 200,
      url: 'https://shop.example.com/a',
      contentType: 'text/html',
      text: '<p>12,000원</p>',
    });
    expect(t.sent[0]!.address).toBe(PUBLIC);
    expect(Object.keys(t.sent[0]!.headers).sort()).toEqual(['accept', 'accept-encoding', 'accept-language', 'user-agent']);
  });

  it.each([
    'http://example.com/',
    'https://example.com:8443/',
    'https://user:pw@example.com/',
    'https://user@example.com/',
    'ftp://example.com/',
    'not a url',
    `https://example.com/${'a'.repeat(2100)}`,
  ])('받지 않는 주소 꼴 %s', async (url) => {
    const t = setup({});
    expect(reason(await t.get(url))).toBe('url');
    expect(t.sent).toEqual([]);
  });

  it('이름이 사설 주소로 풀리거나 하나라도 섞이면 거절한다', async () => {
    const t = setup({}, { 'inner.example.com': ['10.0.0.5'], 'mixed.example.com': [PUBLIC, '127.0.0.1'], 'v6.example.com': [PUBLIC, 'fd00::1'] });
    for (const host of ['inner.example.com', 'mixed.example.com', 'v6.example.com', '127.0.0.1', '0x7f000001', '[::1]']) {
      expect(reason(await t.get(`https://${host}/`))).toBe('blocked');
    }
    expect(t.sent).toEqual([]);
  });

  it('풀리지 않는 이름', async () => {
    const t = setup({}, { 'none.example.com': [] });
    expect(reason(await t.get('https://none.example.com/'))).toBe('dns');
  });

  it('넘겨짚기는 매번 같은 검사를 한다', async () => {
    const to = (location: string) => ({ status: 302, headers: { location } });
    const t = setup(
      {
        'https://a.example.com/': to('https://b.example.com/next'),
        'https://b.example.com/next': { body: 'ok' },
        'https://c.example.com/': to('https://inner.example.com/'),
        'https://d.example.com/': to('http://example.com/'),
        'https://e.example.com/': to('https://169.254.169.254/latest'),
      },
      { 'inner.example.com': ['192.168.0.2'] },
    );
    await expect(t.get('https://a.example.com/')).resolves.toMatchObject({ url: 'https://b.example.com/next', text: 'ok' });
    expect(reason(await t.get('https://c.example.com/'))).toBe('blocked');
    expect(reason(await t.get('https://d.example.com/'))).toBe('url');
    expect(reason(await t.get('https://e.example.com/'))).toBe('blocked');
    expect(t.sent.map((s) => s.url)).not.toContain('https://inner.example.com/');
  });

  it('넘겨짚기는 5번까지', async () => {
    const chain = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`https://x.example.com/${i}`, { status: 301, headers: { location: `/${i + 1}` } }]));
    const five = setup({ ...chain(5), 'https://x.example.com/5': { body: 'end' } });
    expect(reason(await five.get('https://x.example.com/0'))).toBe('status 200');
    expect(reason(await setup(chain(6)).get('https://x.example.com/0'))).toBe('redirects');
  });

  it('압축을 푼 크기로 2MB 를 센다', async () => {
    const big = Buffer.alloc(MAX_BYTES + 1, 'a');
    const t = setup({
      'https://a.example.com/': { headers: { 'content-encoding': 'gzip' }, body: gzipSync(big) },
      'https://b.example.com/': { body: big },
      'https://c.example.com/': { headers: { 'content-encoding': 'br' }, body: brotliCompressSync('작은 글') },
      'https://d.example.com/': { headers: { 'content-encoding': 'zstd' }, body: 'x' },
    });
    expect(reason(await t.get('https://a.example.com/'))).toBe('size');
    expect(reason(await t.get('https://b.example.com/'))).toBe('size');
    await expect(t.get('https://c.example.com/')).resolves.toMatchObject({ text: '작은 글' });
    expect(reason(await t.get('https://d.example.com/'))).toBe('type');
  });

  it('글과 JSON 만 받고 글자 집합을 따른다', async () => {
    const eucKr = Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]); // 「한글」
    const t = setup({
      'https://a.example.com/': { headers: { 'content-type': 'image/png' }, body: 'x' },
      'https://b.example.com/': { headers: { 'content-type': 'application/ld+json' }, body: '{}' },
      'https://c.example.com/': { headers: { 'content-type': 'text/plain; charset=euc-kr' }, body: eucKr },
      'https://d.example.com/': { headers: { 'content-type': 'text/html' }, body: Buffer.concat([Buffer.from('<meta charset="euc-kr">'), eucKr]) },
      'https://e.example.com/': { headers: { 'content-type': '' }, body: 'x' },
    });
    expect(reason(await t.get('https://a.example.com/'))).toBe('type');
    expect(reason(await t.get('https://b.example.com/'))).toBe('status 200');
    await expect(t.get('https://c.example.com/')).resolves.toMatchObject({ text: '한글' });
    await expect(t.get('https://d.example.com/')).resolves.toMatchObject({ text: '<meta charset="euc-kr">한글' });
    expect(reason(await t.get('https://e.example.com/'))).toBe('type');
  });

  it('2xx 가 아니면 상태와 Retry-After 만 준다', async () => {
    const t = setup({ 'https://a.example.com/': { status: 429, headers: { 'retry-after': '120' }, body: 'no' } });
    await expect(t.get('https://a.example.com/')).resolves.toMatchObject({ ok: true, status: 429, text: '', retryAfterSeconds: 120 });
  });

  it('시간이 끝나면 timeout — 이름을 푸는 중에도', async () => {
    const t = setup({});
    t.deps.resolve = () => {
      t.abort.abort();
      return new Promise(() => {});
    };
    expect(reason(await t.get('https://slow.example.com/'))).toBe('timeout');
  });

  it('한 호스트는 1분에 6번, 한 사람은 2번', async () => {
    const t = setup({ 'https://a.example.com/': {} });
    const get = async (client: string) => reason(await t.get('https://a.example.com/', client));
    expect([await get('a'), await get('a')]).toEqual(['status 200', 'status 200']);
    await expect(t.get('https://a.example.com/', 'a')).resolves.toEqual({ ok: false, reason: 'rate', retryAfterSeconds: 60 });
    for (const client of ['b', 'b', 'c', 'c']) expect(await get(client)).toBe('status 200');
    expect(await get('d')).toBe('rate');
    t.tick(60_000);
    expect(await get('d')).toBe('status 200');
  });

  it('스테이징의 가짜 가게만 http·사설 주소를 받는다', async () => {
    const t = setup({ 'http://shop.example.test:8091/a': { body: '가게' } }, { 'shop.example.test': ['10.0.0.9'] }, ['shop.example.test:8091']);
    await expect(t.get('http://shop.example.test:8091/a')).resolves.toMatchObject({ text: '가게' });
    expect(reason(await t.get('http://shop.example.test:9999/a'))).toBe('url');
    // 지켜보기의 `https` 주소는 `http` 로 접속하고, 잦기를 세지 않는다.
    for (let k = 0; k < 3; k++) await expect(t.get('https://shop.example.test:8091/a')).resolves.toMatchObject({ text: '가게', url: 'https://shop.example.test:8091/a' });
    expect(t.sent.at(-1)!.url).toBe('http://shop.example.test:8091/a');
  });
});
