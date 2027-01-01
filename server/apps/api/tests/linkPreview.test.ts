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

  it('title 만 있는 글도 읽는다', () => {
    expect(pageMeta('<title> 제목 </title>')).toEqual({ title: '제목', description: null, image: null });
  });
});
