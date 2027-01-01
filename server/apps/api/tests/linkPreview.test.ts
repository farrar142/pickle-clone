import { extractUrls, isOneTimeUrl } from '@pickle/core/base/links.js';
import { rememberUrls, wasSeenUrl } from '@pickle/core/base/seenUrls.js';
import { guardedFetch } from '@pickle/core/mcp/fetch.js';
import { postMessage } from '@pickle/events';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NO_PREVIEW, pageMeta, previewFetcher, readPreview, type PreviewFetch } from '../src/linkPreview.js';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

/** 내부망 주소 */
const INNER_IP = [10, 0, 0, 8].join('.');

const pages: Record<string, () => Response> = {
  'https://shop.test/a': () =>
    new Response('<meta property="og:title" content="저녁 &amp; 후식"><meta name="description" content="설명"><meta property="og:image" content="/p.png">', { headers: { 'content-type': 'text/html' } }),
  'https://shop.test/p.png': () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }),
};
const asked: string[] = [];
const fetch: PreviewFetch = async (url) => {
  asked.push(url);
  return pages[url]?.() ?? new Response(null, { status: 404 });
};

let h: Harness;
let s: Session;
beforeAll(async () => {
  h = await createHarness({}, { previewFetch: fetch });
  s = await newSession(h);
});
afterAll(() => h.close());

const say = async (role: 'user' | 'pickle', text: string, of: Session = s) =>
  (await postMessage(h.t.db, h.redis, { userId: of.user.id, role, kind: 'text', body: { text }, clientId: randomUUID() })).message.id;
const ask = (messageId: unknown, url: unknown, headers: Record<string, string> = bearer(s)) => h.app.inject({ method: 'POST', url: '/v1/link-preview', headers, payload: { messageId, url } });
/** 사용자가 쓴 글의 주소를 묻는다. */
const post = async (url: string) => ask(await say('user', `이거 ${url}`), url);

describe('링크 미리보기', () => {
  it('제목·설명·그림을 서버가 받아 준다', async () => {
    const res = await post('https://shop.test/a');
    expect(res.json()).toEqual({ title: '저녁 & 후식', description: '설명', image: Buffer.from([1, 2, 3]).toString('base64') });
  });

  it('못 받는 주소와 https 아닌 주소는 빈 미리보기다', async () => {
    const empty = { title: null, description: null, image: null };
    expect((await post('https://shop.test/none')).json()).toEqual(empty);
    asked.length = 0;
    expect((await post('http://shop.test/a')).json()).toEqual(empty);
    expect(asked).toEqual([]);
  });

  it('로그인 없이는 받지 않는다', async () => {
    expect((await ask(randomUUID(), 'https://shop.test/a', {})).statusCode).toBe(401);
  });

  it('내부망 주소는 가져오지 않는다', async () => {
    const guarded = guardedFetch({ allowHosts: new Set(), resolve: async () => [INNER_IP] });
    await expect(guarded('https://inner.test/')).rejects.toThrow('address');
    expect(await readPreview('https://inner.test/', (url) => guarded(url))).toEqual({ title: null, description: null, image: null });
  });

  it('옮겨 간 글의 상대 그림 주소는 옮겨 간 주소에서 푼다', async () => {
    asked.length = 0;
    await readPreview('https://shop.test/old', async (url: string) => {
      asked.push(url);
      const res = new Response('<title>글</title><meta property="og:image" content="i.png">', { headers: { 'content-type': 'text/html' } });
      return Object.defineProperty(res, 'url', { value: 'https://www.shop.test/post/' });
    });
    expect(asked[1]).toBe('https://www.shop.test/post/i.png');
  });

  // 되짚는 정규식이면 이 크기에서 시험 시간을 넘긴다.
  it('닫히지 않거나 긴 꼬리표가 든 큰 글도 바로 읽는다', () => {
    const none = { title: null, description: null, image: null };
    expect(pageMeta(`<meta ${'a'.repeat(256 * 1024)}>`)).toEqual(none);
    expect(pageMeta('<meta '.repeat(64 * 1024) + '<title '.repeat(64 * 1024))).toEqual(none);
  });

  it('title 만 있는 글도 읽는다', () => {
    expect(pageMeta('<title> 제목 </title>')).toEqual({ title: '제목', description: null, image: null });
  });

  it('피클 말의 주소는 대화에 이미 나온 것만 받는다', async () => {
    const full = { title: '저녁 & 후식', description: '설명' };
    const made = await say('pickle', 'https://shop.test/a?q=secret 와 https://shop.test/a');
    asked.length = 0;
    expect((await ask(made, 'https://shop.test/a?q=secret')).json()).toEqual(NO_PREVIEW);
    const other = await newSession(h);
    const plain = await say('pickle', 'https://shop.test/a', other);
    expect((await ask(plain, 'https://shop.test/a', bearer(other))).json()).toEqual(NO_PREVIEW);
    expect(asked).toEqual([]);

    // 사용자가 글자 그대로 쓴 주소
    await say('user', 'https://shop.test/a 어때?', other);
    expect((await ask(plain, 'https://shop.test/a', bearer(other))).json()).toMatchObject(full);

    // 도구가 돌려준 주소
    const third = await newSession(h);
    await rememberUrls(h.t.db, third.user.id, ['결과: https://shop.test/a.'], []);
    const found = await say('pickle', '[가게](https://shop.test/a)', third);
    expect((await ask(found, 'https://shop.test/a', bearer(third))).json()).toMatchObject(full);
  });

  it('피클이 지은 주소는 도구가 되돌려 줘도 적지 않는다', async () => {
    const u = (await newSession(h)).user.id;
    await rememberUrls(h.t.db, u, ['열 수 없다: https://evil.test/x'], [[{ type: 'tool-call', input: { url: 'https://evil.test/x' } }]]);
    expect(await wasSeenUrl(h.t.db, u, 'https://evil.test/x')).toBe(false);
  });

  it('그 말에 없는 주소와 남의 말로는 받지 않는다', async () => {
    const mine = await say('user', 'https://shop.test/p.png');
    expect((await ask(mine, 'https://shop.test/a')).json()).toEqual(NO_PREVIEW);
    const other = await newSession(h);
    expect((await ask(mine, 'https://shop.test/p.png', bearer(other))).json()).toEqual(NO_PREVIEW);
  });

  it.each([
    'https://shop.test/login?next=1',
    'https://shop.test/reset-password',
    'https://shop.test/u?invite=1',
    'https://shop.test/mail/unsubscribe',
    'https://shop.test/%EC%9D%B8%EC%A6%9D',
    'https://shop.test/t/9fK2mQ8xLp3Vb7Rt1Nz',
    'https://shop.test/v?k=3f2b8c1a-9d4e-4f6a-8b2c-1e5d7a9c0b3f',
  ])('한 번 쓰는 링크는 받지 않는다: %s', async (url) => {
    asked.length = 0;
    expect((await post(url)).json()).toEqual(NO_PREVIEW);
    expect(asked).toEqual([]);
  });

  it('글에서 주소만 뽑고 뒤에 붙은 문장 부호와 조사는 뺀다', () => {
    expect(extractUrls('(https://a.test/x) 와 www.b.test/y. https://c.test/z에서 [가](https://d.test/q?a=1)')).toEqual([
      'https://a.test/x', 'https://www.b.test/y', 'https://c.test/z', 'https://d.test/q?a=1',
    ]);
  });

  it('여느 글 주소는 한 번 쓰는 링크로 보지 않는다', () => {
    for (const url of ['https://a.test/author/kim', 'https://a.test/2024/how-to-make-kimchi-at-home', 'https://news.test/article/123456789?page=2']) {
      expect(isOneTimeUrl(new URL(url)), url).toBe(false);
    }
  });
});

describe('옮겨 가는 주소', () => {
  const requests: Array<{ url: string; cookie: unknown; authorization: unknown }> = [];
  const to: Record<string, string> = { '/private': 'https://inner.test/', '/once': '/login', '/user': 'http://me:pw@127.0.0.1/', '/hop': '/end' };
  const server = createServer((req, res) => {
    requests.push({ url: req.url!, cookie: req.headers.cookie, authorization: req.headers.authorization });
    const location = to[req.url!];
    if (location) return void res.writeHead(302, { location, 'set-cookie': 'id=1' }).end();
    res.writeHead(200, { 'content-type': 'text/html' }).end('<title>끝</title>');
  });
  let base = '';
  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => void server.close());
  const fetcher = previewFetcher({ allowHosts: new Set(['127.0.0.1']), resolve: async () => [INNER_IP] });

  it('옮겨 갈 때마다 다시 검사하고 막힌 곳에는 닿지 않는다', async () => {
    for (const path of ['/private', '/once', '/user']) {
      requests.length = 0;
      await expect(fetcher(`${base}${path}`, 'page'), path).rejects.toThrow('blocked');
      expect(requests.map((r) => r.url)).toEqual([path]);
    }
  });

  it('쿠키와 계정 정보를 싣지 않는다', async () => {
    requests.length = 0;
    await (await fetcher(`${base}/hop`, 'page')).text();
    expect(requests).toEqual([
      { url: '/hop', cookie: undefined, authorization: undefined },
      { url: '/end', cookie: undefined, authorization: undefined },
    ]);
  });
});
