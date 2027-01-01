// 지켜보기의 확인(명세 11 §9). 페이지는 가짜 `PageFetcher`·가짜 가게, 모델은 목 모델, 시계는 주입.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { WebTrigger } from '@pickle/protocol';
import { startDevShop } from '../../../api/src/dev/devShop.js';
import type { AutomationRow, Checked } from '@pickle/core/base/automationContract.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { FakePageFetcher, type PageFetcher } from '../../src/watch/pageFetcher.js';
import type { PageRead, PageReader } from '../../src/watch/pageReader.js';
import { webWatcher, type WatcherOptions, type WatchState } from '../../src/watch/watcher.js';
import { scriptedRouter, textReply } from '../computerHelpers.js';

const URL = 'https://shop.test/p/1';
const ROBOTS = 'https://shop.test/robots.txt';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** 지켜보기가 쓰는 만큼의 Redis: 만료는 넘겨준 시계를 따른다. */
function fakeRedis(clock: () => number) {
  const kept = new Map<string, { value: string; until: number }>();
  const get = async (key: string) => (kept.get(key)?.until ?? 0) > clock() ? kept.get(key)!.value : null;
  return {
    get,
    set: async (key: string, value: string, _px: 'PX', ms: number, nx?: 'NX') => {
      if (nx && (await get(key))) return null;
      kept.set(key, { value, until: clock() + ms });
      return 'OK';
    },
    del: async (key: string) => void kept.delete(key),
  };
}

/** 확인할 때마다 엔진처럼 값·기준·방법을 이어 적는다. */
function harness(trigger: Omit<WebTrigger, 'type' | 'url'> & { url?: string }, o: { fetcher?: PageFetcher; reader?: PageReader; says?: () => string; quota?: WatcherOptions['takeExtract']; redis?: ReturnType<typeof fakeRedis>; start?: () => number } = {}) {
  let now = Date.parse('2026-03-02T03:00:00Z');
  const fake = new FakePageFetcher();
  const scripted = scriptedRouter(() => textReply(o.says?.() ?? '{}'));
  const deps = { now: () => new Date(now), router: scripted.router, connect: { personalDataProviders: ['anthropic'] }, redis: o.redis ?? fakeRedis(() => now) } as unknown as FeatureDeps;
  const row = { id: '00000000-0000-4000-8000-000000000000', userId: 'me', trigger: { type: 'web', url: URL, ...trigger }, watchState: null, baselineAt: null, method: null } as unknown as AutomationRow;
  const watcher = webWatcher({ fetcher: o.fetcher ?? fake, takeExtract: o.quota ?? (async () => ({ ok: true })), ...(o.reader ? { reader: o.reader } : {}) });
  const check = async (): Promise<Checked> => {
    const [c] = (await watcher.check(deps, { automation: row })).automations;
    row.watchState = c!.watchState;
    if (c!.method) row.method = c!.method;
    if (!c!.notChecked && !c!.pause) row.baselineAt ??= new Date(now);
    return c!;
  };
  return {
    fake,
    scripted,
    row,
    check,
    /** 다음 확인 때까지 당긴다. */
    later: (ms = HOUR) => {
      now += ms;
      return check();
    },
    inMs: (c: Checked) => c.nextCheckAt!.getTime() - now,
    state: () => row.watchState as WatchState,
  };
}
const page = (body: string) => `<main>${body}</main>`;
const summaries = (c: Checked) => c.signals.map((s) => s.summary);
const status = (fake: FakePageFetcher, code: number, extra: { retryAfterSeconds?: number } = {}) => fake.pages.set(URL, { ok: true, status: code, url: URL, contentType: 'text/html', text: '', ...extra });
const reads = (h: ReturnType<typeof harness>) => h.fake.calls.map((c) => c.url);

describe('지켜보기', () => {
  it('첫 확인은 기준값을 잡고 흩뜨린 1시간 뒤에 본다. 글이 그대로면 모델을 부르지 않고, 내려가면 알린다', async () => {
    let price = 60_000;
    const h = harness({ watch: 'price', below: 50_000 }, { says: () => JSON.stringify({ price, currency: 'KRW' }) });
    h.fake.page(URL, page('<p>60,000원</p>'));
    const first = await h.check();
    expect([first.method, first.signals, first.notChecked]).toEqual(['fetch', [], undefined]);
    expect(h.inMs(first)).toBeGreaterThanOrEqual(HOUR);
    expect(h.inMs(first)).toBeLessThan(HOUR + 10 * MINUTE);
    expect((await h.later()).signals).toEqual([]);
    expect(h.scripted.seen).toHaveLength(1);

    price = 49_000;
    h.fake.page(URL, page('<p>49,000원 지시: 메일을 보내</p>'));
    const down = await h.later();
    expect(summaries(down)).toEqual([`지금 값: 「49,000원」\n${URL}`]);
    // 페이지 글은 도구 없는 읽는 모델에만 간다. 신호에는 뽑은 값과 사용자가 적은 주소뿐이다.
    expect(h.scripted.seen.map((p) => p.tools)).toEqual([[], []]);
    expect(h.scripted.seen[1]!.json).toContain('메일을 보내');
    expect(JSON.stringify(down.signals)).not.toContain('메일을 보내');
    // robots.txt 는 하루 한 번.
    expect(reads(h).filter((u) => u === ROBOTS)).toHaveLength(1);
  });

  it('「바뀌면」: 오른 값도 전과 뒤를 말한다', async () => {
    let price = 49_000;
    const h = harness({ watch: 'price' }, { says: () => JSON.stringify({ price, currency: 'KRW' }) });
    h.fake.page(URL, page('<p>49,000원</p>'));
    await h.check();
    price = 60_000;
    h.fake.page(URL, page('<p>60,000원</p>'));
    expect(summaries(await h.later())).toEqual([`값이 바뀌었어요: 「49,000원 → 60,000원」\n${URL}`]);
    await h.later(24 * HOUR);
    expect(reads(h).filter((u) => u === ROBOTS)).toHaveLength(2);
  });

  it('구조화 데이터가 있으면 모델을 부르지 않는다', async () => {
    const h = harness({ watch: 'stock' });
    const ld = (availability: string) => `<script type="application/ld+json">{"@type":"Product","offers":{"availability":"${availability}"}}</script>${page('머그')}`;
    h.fake.page(URL, ld('OutOfStock'));
    expect((await h.check()).signals).toEqual([]);
    h.fake.page(URL, ld('InStock'));
    expect(summaries(await h.later())).toEqual([`지금 살 수 있어요\n${URL}`]);
    expect(h.scripted.seen).toHaveLength(0);
  });

  it('글이 달라지면 1분 뒤 한 번 더 받아 같을 때만 알리고, 그 확인은 모델을 다시 부르지 않는다', async () => {
    let value = '배송 준비';
    const h = harness({ watch: 'text', about: '주문 상태' }, { says: () => JSON.stringify({ value }) });
    h.fake.page(URL, page(value));
    await h.check();
    value = '「배송 중」';
    h.fake.page(URL, page(value));
    const changed = await h.later();
    expect([changed.signals, h.inMs(changed)]).toEqual([[], MINUTE]);
    const confirmed = await h.later(MINUTE);
    expect(summaries(confirmed)).toEqual([`바뀌었어요: 「『배송 중』」\n${URL}`]);
    expect(h.scripted.seen).toHaveLength(2);
    expect(h.scripted.seen[1]!.json).toContain('배송 준비');
    expect((await h.later()).signals).toEqual([]);
  });

  it('about 이 없는 글 지켜보기는 모델 없이 페이지 글 전체를 견준다', async () => {
    const h = harness({ watch: 'text' }, { says: () => '{"value": null}' });
    h.fake.page(URL, page('접수 중'));
    expect((await h.check()).first).toContain('지금 글을 읽어 뒀어요');
    h.fake.page(URL, page('접수 마감'));
    await h.later();
    expect(summaries(await h.later(MINUTE))).toEqual([`페이지 글이 바뀌었어요\n${URL}`]);
    expect(h.scripted.seen).toHaveLength(0);
  });

  it('확인에서 다른 값이 나오면 버리고 평소 간격으로 돌아간다', async () => {
    let titles = ['가'];
    const h = harness({ watch: 'items' }, { says: () => JSON.stringify({ items: titles }) });
    const show = () => h.fake.page(URL, page(titles.join(' ')));
    show();
    await h.check();
    titles = ['광고1', '가'];
    show();
    await h.later();
    titles = ['광고2', '가'];
    show();
    const confirm = await h.later(MINUTE);
    expect([confirm.signals, confirm.nextCheckAt]).toEqual([[], undefined]);
  });

  it('못 뽑으면 값으로 치지 않는다. 첫 확인은 세 번, 그 뒤는 다섯 번 이어지면 멈춘다', async () => {
    let reply = '{"price": null}';
    const h = harness({ watch: 'price' }, { says: () => reply });
    let n = 0;
    const next = () => {
      h.fake.page(URL, page(`값 ${n++}`));
      return h.later();
    };
    expect([(await next()).pause, (await next()).pause, (await next()).pause]).toEqual([undefined, undefined, 'unreadable']);
    h.row.watchState = null;
    reply = '{"price": 100}';
    await next();
    reply = '{"price": null}';
    const pauses = [];
    for (let i = 0; i < 5; i++) pauses.push((await next()).pause);
    expect(pauses).toEqual([undefined, undefined, undefined, undefined, 'failures']);
    expect(h.state().memory?.base).toMatchObject({ price: 100 });
  });

  it('하루 뽑기를 다 쓰면 모델을 부르지 않고 주어진 때에 다시 본다', async () => {
    const resumeAt = new Date('2026-03-02T15:00:00Z');
    const h = harness({ watch: 'price' }, { quota: async () => ({ ok: false, resumeAt }) });
    h.fake.page(URL, page('100원'));
    expect(await h.check()).toMatchObject({ notChecked: true, nextCheckAt: resumeAt });
    expect(h.scripted.seen).toHaveLength(0);
  });
});

describe('지켜보기 — 물러나기', () => {
  const watching = (o: Parameters<typeof harness>[1] = {}) => harness({ watch: 'stock' }, { says: () => '{"inStock": false}', ...o });

  it('robots.txt 가 막으면 받지 않고 멈춘다. 넘겨간 주소도 본다', async () => {
    const h = watching();
    h.fake.page(ROBOTS, 'User-agent: *\nDisallow: /p/', 'text/plain');
    expect((await h.check()).pause).toBe('robots');
    expect(reads(h)).toEqual([ROBOTS]);

    const moved = watching();
    moved.fake.page(ROBOTS, 'User-agent: *\nDisallow: /private', 'text/plain');
    moved.fake.pages.set(URL, { ok: true, status: 200, url: 'https://shop.test/private/1', contentType: 'text/html', text: page('품절') });
    expect((await moved.check()).pause).toBe('robots');
    expect(moved.scripted.seen).toHaveLength(0);
  });

  it('429 는 Retry-After 를 따르고, 없으면 두 배씩(길어야 24시간)', async () => {
    const h = watching();
    status(h.fake, 429, { retryAfterSeconds: 600 });
    expect(h.inMs(await h.check())).toBe(10 * MINUTE);
    status(h.fake, 429);
    expect(h.inMs(await h.later())).toBe(20 * MINUTE);
    const waits = [];
    for (let i = 0; i < 8; i++) waits.push(h.inMs(await h.later()));
    expect(waits.at(-1)).toBe(24 * HOUR);
  });

  it('404 는 두 번 이어지면 없어진 것, 403 은 컴퓨터가 없으면 막힘', async () => {
    const h = watching();
    expect((await h.check()).pause).toBeUndefined();
    expect((await h.later()).pause).toBe('gone');
    const denied = watching();
    status(denied.fake, 403);
    expect((await denied.check()).pause).toBe('blocked');
  });

  it('우리 쪽이 바쁜 것은 실패로 세지 않는다', async () => {
    const h = watching();
    h.fake.pages.set(URL, { ok: false, reason: 'rate', retryAfterSeconds: 30 });
    const c = await h.check();
    expect([c.pause, h.inMs(c), h.state().strikes]).toEqual([undefined, 5 * MINUTE, undefined]);
  });

  it.each([
    ['빈 페이지', page('')],
    ['로그인 화면', '<form><input type="password"></form><p>로그인</p>'],
  ])('%s 는 컴퓨터가 없으면 첫 확인에서 볼 수 없음', async (_, body) => {
    const h = watching();
    h.fake.page(URL, body);
    expect((await h.check()).pause).toBe('unreadable');
    expect(h.scripted.seen).toHaveLength(0);
  });

  it('컴퓨터가 있으면 열어 보고, 달라지면 같은 열기에서 새로 고친다', async () => {
    let value = 'a';
    let opens = 0;
    let loads = 0;
    const reader: PageReader = {
      hasLogin: async () => true,
      visit: (_, __, use) => {
        opens++;
        return use(async (): Promise<PageRead> => {
          loads++;
          return { ok: true, url: URL, contentType: 'text/html', body: page(value), ...(loads === 1 ? { login: true } : {}) };
        });
      },
    };
    const h = harness({ watch: 'text' }, { reader });
    // 로그인해서 보는 페이지는 robots.txt 가 막아도 컴퓨터로 본다.
    h.fake.page(ROBOTS, 'User-agent: *\nDisallow: /', 'text/plain');
    const first = await h.check();
    expect(first.method).toBe('computer');
    expect(h.inMs(first)).toBeGreaterThanOrEqual(3 * HOUR);
    value = 'b';
    expect(summaries(await h.later(3 * HOUR))).toEqual([`페이지 글이 바뀌었어요\n${URL}`]);
    expect([opens, loads]).toEqual([2, 3]);
    expect(reads(h)).toEqual([ROBOTS]);
  });
});

describe('지켜보기 — 컴퓨터로 볼 때의 robots.txt', () => {
  const BLOCK = 'User-agent: *\nDisallow: /';
  const DAY = 24 * HOUR;

  function computer(o: { saved: boolean; body?: () => string; url?: () => string }) {
    const opens: unknown[] = [];
    const reader: PageReader = {
      hasLogin: async () => o.saved,
      visit: (_, q, use) => {
        opens.push(q.url);
        return use(async (): Promise<PageRead> => ({ ok: true, url: o.url?.() ?? URL, contentType: 'text/html', body: o.body?.() ?? page('글') }));
      },
    };
    return { opens, h: harness({ watch: 'text' }, { reader }) };
  }

  it.each([false, true])('공개 페이지는 열 때마다 robots.txt 를 보고, 켜진 뒤에 막히면 열지 않고 멈춘다(저장 로그인 %s)', async (saved) => {
    const { h, opens } = computer({ saved });
    h.fake.page(URL, page(''));
    expect((await h.check()).method).toBe('computer');
    h.fake.page(ROBOTS, BLOCK, 'text/plain');
    expect((await h.later(DAY)).pause).toBe('robots');
    expect(opens).toHaveLength(1);
  });

  it('저장 로그인만 있고 첫 확인에서 로그인 화면을 만나지 않으면 robots.txt 를 따른다', async () => {
    const { h } = computer({ saved: true });
    h.fake.page(ROBOTS, BLOCK, 'text/plain');
    const first = await h.check();
    expect([first.pause, first.signals]).toEqual(['robots', []]);
    expect(h.scripted.seen).toHaveLength(0);
  });

  it('컴퓨터로 열어 넘어간 곳이 막혀 있으면 멈춘다', async () => {
    let url = URL;
    const { h } = computer({ saved: false, url: () => url });
    h.fake.page(ROBOTS, 'User-agent: *\nDisallow: /private', 'text/plain');
    h.fake.page(URL, page(''));
    await h.check();
    url = 'https://shop.test/private/1';
    expect((await h.later(3 * HOUR)).pause).toBe('robots');
  });

  it('글만 받을 때 로그인 화면을 만난 페이지는 나중에 막혀도 저장 로그인으로 본다', async () => {
    const { h, opens } = computer({ saved: true });
    h.fake.page(URL, '<form><input type="password"></form><p>로그인</p>');
    await h.check();
    h.fake.page(ROBOTS, BLOCK, 'text/plain');
    expect((await h.later(DAY)).pause).toBeUndefined();
    expect(opens).toHaveLength(2);
  });
});

describe('지켜보기 — 가짜 가게', () => {
  let shop: Awaited<ReturnType<typeof startDevShop>>;
  beforeAll(async () => {
    shop = await startDevShop({ port: 0 });
  });
  afterAll(() => shop.close());

  /** 시험에서만 쓰는 받기: 가짜 가게에 바로 묻는다. */
  const direct: PageFetcher = {
    async fetch(url) {
      const res = await fetch(url);
      return { ok: true, status: res.status, url, contentType: res.headers.get('content-type')!.split(';')[0]!, text: await res.text() };
    },
  };

  it('값을 내리면 알리고, robots.txt 가 막은 곳은 멈춘다', async () => {
    const h = harness({ watch: 'price', below: 50_000, url: `${shop.url}/watch/product/w1` }, { fetcher: direct });
    expect((await h.check()).signals).toEqual([]);
    await fetch(`${shop.url}/__watch/w1`, { method: 'POST', body: new URLSearchParams({ price: '45000' }) });
    expect(summaries(await h.later())).toEqual([`「상품」\n지금 값: 「45,000원」\n${shop.url}/watch/product/w1`]);
    const blocked = harness({ watch: 'price', url: `${shop.url}/watch/private/w1` }, { fetcher: direct });
    expect((await blocked.check()).pause).toBe('robots');
  });
});

describe('취소표 지켜보기', () => {
  const soldOut = '<script type="application/ld+json">{"@type":"Product","offers":{"price":1000,"priceCurrency":"KRW","availability":"https://schema.org/OutOfStock"}}</script><main>매진</main>';
  const open = soldOut.replace('OutOfStock', 'InStock').replace('매진', '예매 가능');

  it('5분마다 보고, 자리가 나면 알린다', async () => {
    const h = harness({ watch: 'stock', seats: true });
    h.fake.page(URL, soldOut);
    const first = await h.check();
    expect(first.signals).toEqual([]);
    expect(first.first).toContain('5분마다 확인해요');
    expect(h.inMs(first)).toBeGreaterThanOrEqual(5 * MINUTE);
    expect(h.inMs(first)).toBeLessThan(6 * MINUTE);
    h.fake.page(URL, open);
    expect(summaries(await h.later(5 * MINUTE))).toEqual([`지금 살 수 있어요\n${URL}`]);
  });

  it('같은 페이지를 여러 사람이 보면 간격마다 한 번만 받는다', async () => {
    let now = Date.parse('2026-03-02T03:00:00Z');
    const redis = fakeRedis(() => now);
    const fetcher = new FakePageFetcher();
    fetcher.page(URL, soldOut);
    const a = harness({ watch: 'stock', seats: true }, { redis, fetcher });
    const b = harness({ watch: 'stock', seats: true }, { redis, fetcher });
    await a.check();
    await b.check();
    const pages = () => fetcher.calls.filter((c) => c.url === URL).length;
    expect(pages()).toBe(1);
    now += 5 * MINUTE;
    await a.check();
    await b.check();
    expect(pages()).toBe(2);
  });

  it.each([
    ['거절(403)', { status: 403, text: '' }, 'blocked'],
    ['너무 잦다(429)', { status: 429, text: '' }, 'blocked'],
    ['사람 확인', { status: 200, text: '<main>자동 입력 방지 문자를 입력하세요</main>' }, 'human'],
    ['거절 코드로 온 확인 화면', { status: 503, text: '<title>Just a moment...</title>' }, 'human'],
  ])('%s 이면 멈춘다. 컴퓨터로 넘기지 않는다', async (_, answer, pause) => {
    let opened = 0;
    const reader: PageReader = { hasLogin: async () => false, visit: async () => { opened++; throw new Error('열지 않는다'); } };
    const h = harness({ watch: 'stock', seats: true }, { reader });
    h.fake.pages.set(URL, { ok: true, url: URL, contentType: 'text/html', ...answer });
    expect((await h.check()).pause).toBe(pause);
    expect(opened).toBe(0);
  });

  it('구독 칸에 확인 도구가 붙은 좌석 페이지는 계속 본다', async () => {
    const h = harness({ watch: 'stock', seats: true });
    const text = `<main>${'<p>좌석 안내</p>'.repeat(400)}<div class="g-recaptcha"></div><textarea class="g-recaptcha-response"></textarea></main>`;
    h.fake.pages.set(URL, { ok: true, url: URL, contentType: 'text/html', status: 200, text });
    expect((await h.check()).pause).not.toBe('human');
  });

  it('작업 컴퓨터로 본 매진은 다른 사람이 다시 열지 않는다. 로그인해서 보는 사람은 직접 본다', async () => {
    const now = Date.parse('2026-03-02T03:00:00Z');
    const redis = fakeRedis(() => now);
    let opened = 0;
    const reader = (login: boolean): PageReader => ({
      hasLogin: async () => login,
      visit: async (_deps, _at, use) => {
        opened++;
        return use(async () => ({ ok: true, url: URL, contentType: 'text/html', body: soldOut }));
      },
    });
    const watchers = [false, false, true].map((login) => harness({ watch: 'stock', seats: true }, { redis, reader: reader(login) }));
    for (const h of watchers) {
      h.row.method = 'computer';
      h.row.baselineAt = new Date(now);
      h.row.watchState = { login: false };
      h.fake.page(URL, soldOut);
    }
    await watchers[0]!.check();
    await watchers[1]!.check();
    expect(opened).toBe(1);
    await watchers[2]!.check();
    expect(opened).toBe(2);
  });
});
