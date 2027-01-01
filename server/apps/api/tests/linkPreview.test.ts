import { guardedFetch } from '@pickle/core/mcp/fetch.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pageMeta, readPreview } from '../src/linkPreview.js';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

const pages: Record<string, () => Response> = {
  'https://shop.test/a': () =>
    new Response('<meta property="og:title" content="저녁 &amp; 후식"><meta name="description" content="설명"><meta property="og:image" content="/p.png">', { headers: { 'content-type': 'text/html' } }),
  'https://shop.test/p.png': () => new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'image/png' } }),
};
const asked: string[] = [];
const fetch = async (url: string) => {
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

const post = (url: unknown, headers: Record<string, string> = bearer(s)) => h.app.inject({ method: 'POST', url: '/v1/link-preview', headers, payload: { url } });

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
    expect((await post('https://shop.test/a', {})).statusCode).toBe(401);
  });

  it('내부망 주소는 가져오지 않는다', async () => {
    const guarded = guardedFetch({ allowHosts: new Set(), resolve: async () => ['10.0.0.8'] });
    await expect(guarded('https://inner.test/')).rejects.toThrow('address');
    expect(await readPreview('https://inner.test/', guarded)).toEqual({ title: null, description: null, image: null });
  });

  it('옮겨 간 글의 상대 그림 주소는 옮겨 간 주소에서 푼다', async () => {
    asked.length = 0;
    await readPreview('https://shop.test/old', async (url) => {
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
});
