import { describe, expect, it } from 'vitest';
import { FakePageFetcher, httpPageFetcher, pageFetcherOf } from '../../src/watch/pageFetcher.js';

describe('PageFetcher', () => {
  it('fetcher 에 주소와 사람을 보내고 답을 그대로 준다', async () => {
    let seen: [string, unknown] | undefined;
    const adapter = httpPageFetcher('http://fetcher:8095', async (url, init) => {
      seen = [String(url), JSON.parse(String(init?.body))];
      return Response.json({ ok: false, reason: 'blocked' });
    });
    await expect(adapter.fetch('https://a.example.com/', 'u1')).resolves.toEqual({ ok: false, reason: 'blocked' });
    expect(seen).toEqual(['http://fetcher:8095/fetch', { url: 'https://a.example.com/', client: 'u1' }]);
  });

  it('닿지 못하면 unavailable', async () => {
    const down = httpPageFetcher('http://fetcher:8095', async () => Promise.reject(new Error('down')));
    const broken = httpPageFetcher('http://fetcher:8095', async () => new Response('', { status: 500 }));
    for (const adapter of [down, broken]) await expect(adapter.fetch('https://a.example.com/', 'u1')).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });

  it('주소가 없으면 어댑터가 없다', () => {
    expect(pageFetcherOf({})).toBeUndefined();
    expect(pageFetcherOf({ PAGE_FETCHER_URL: 'http://fetcher:8095' })).toBeDefined();
  });

  it('가짜는 부른 것을 남긴다', async () => {
    const fake = new FakePageFetcher();
    fake.page('https://a.example.com/', '글');
    await expect(fake.fetch('https://a.example.com/', 'u1')).resolves.toMatchObject({ text: '글' });
    await expect(fake.fetch('https://b.example.com/', 'u1')).resolves.toMatchObject({ status: 404 });
    expect(fake.calls).toHaveLength(2);
  });
});
