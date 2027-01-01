import { afterEach, describe, expect, it } from 'vitest';
import { harness } from './fakes.js';

let h: Awaited<ReturnType<typeof harness>>;
afterEach(() => h.close());

const controls = (who: number) =>
  h.neko.got.all.filter((e) => e.who === who && e.event.startsWith('control/') && e.event !== 'control/request').map((e) => e.event);

describe('거르기', () => {
  it('허용 목록 밖의 말·키·단추는 neko 로 가지 않는다', async () => {
    h = await harness();
    const page = await h.open('r1', 1, 1);
    for (const bad of [
      { t: 'control/paste', text: 'x' },
      { t: 'clipboard/set', text: 'x' },
      { t: 'screen/set', width: 1 },
      { t: 'keydown', keysym: 0xffe3 }, // Control
      { t: 'keydown', keysym: 0xffe9 }, // Alt
      { t: 'keydown', keysym: 0xffeb }, // Super
      { t: 'keydown', keysym: 0xffbe }, // F1
      { t: 'move', x: 1.5, y: 1 },
      { t: 'buttondown', code: 3 },
    ]) page.send(bad);
    page.send({ t: 'down', button: 3 });
    page.send({ t: 'up' });
    page.send({ t: 'scroll', dx: 0, dy: 400, control_key: true });
    await h.flushInput(page, 1);
    expect(h.neko.got.all.filter((e) => e.event.startsWith('control/') && e.event !== 'control/request').map((e) => [e.event, e.payload])).toEqual([
      ['control/buttondown', { code: 1 }],
      ['control/buttonup', { code: 1 }],
      ['control/scroll', { delta_x: 0, delta_y: 10, control_key: false }],
      ['control/keydown', { keysym: 0x7e }],
      ['control/keyup', { keysym: 0x7e }],
    ]);
  });

  it('보기 전용 세션의 조작은 neko 로 가지 않고 알리지도 않는다', async () => {
    h = await harness();
    const page = await h.open('t1', 1, 1, { viewOnly: true });
    page.send({ t: 'down' });
    page.send({ t: 'keydown', keysym: 0x61 });
    // pong 이 오면 앞의 말은 서버가 읽었다.
    page.ws.ping();
    await new Promise((resolve) => page.ws.once('pong', resolve));
    expect(controls(1)).toEqual([]);
    expect(h.api.activities).toEqual([]);
  });

  it('보던 연결이 끊기면 api 에 알리고, 넘겨받은 화면은 알리지 않는다', async () => {
    h = await harness();
    const driving = await h.open('r1', 1, 1);
    driving.ws.close();
    const viewing = await h.open('t1', 1, 2, { viewOnly: true });
    viewing.ws.close();
    while (!h.api.lefts.length) await new Promise<void>((r) => setImmediate(r));
    expect(h.api.lefts).toEqual(['t1']);
  });

  it('호스트를 모르거나 http(s) 가 아니면 보내지 않고, 누른 것은 뗀다', async () => {
    h = await harness();
    const page = await h.open('r1', 1, 1);
    page.send({ t: 'down' });
    await h.neko.got.next((e) => e.event === 'control/buttondown');
    h.store.setHost('r1', '');
    await h.neko.got.next((e) => e.event === 'control/buttonup');
    await page.got.next((m) => m.t === 'host' && m.host === '');
    page.send({ t: 'down' });
    page.send({ t: 'keydown', keysym: 0x61 });
    // 호스트 꼴이 아닌 값도 모르는 것이다.
    h.store.setHost('r1', 'chrome://settings');
    page.send({ t: 'down' });
    // pong 이 오면 앞의 말은 서버가 읽었다(같은 순서로 온다).
    page.ws.ping();
    await new Promise((resolve) => page.ws.once('pong', resolve));
    h.store.setHost('r1', 'shop.example');
    await h.flushInput(page, 1);
    expect(controls(1)).toEqual(['control/buttondown', 'control/buttonup', 'control/keydown', 'control/keyup']);
  });

  it('조작 내용은 로그에 남지 않고, 토큰을 내지 않으면 끊는다', async () => {
    h = await harness({ authTimeoutMs: 20 });
    const stranger = await h.connect();
    stranger.send({ t: 'down' });
    await stranger.done;
    expect(h.neko.got.all).toEqual([]);

    const page = await h.open('r1', 1, 1);
    page.send({ t: 'keydown', keysym: 0x100d55c });
    page.send({ t: 'answer', sdp: 'v=0\r\ns=secret-sdp\r\n' });
    await h.flushInput(page, 1);
    expect(h.logs.join('\n')).not.toMatch(/100d55c|16831836|secret|tok-/);
    expect(h.logs).toContain('session open 1 r1');
  });
});

describe('신호 순서', () => {
  // neko 는 후보를 offer 보다 먼저 보내기도 한다. 페이지는 offer 를 걸기 전의 후보를 받지 못한다.
  it('offer 보다 먼저 온 후보는 offer 뒤에 보낸다', async () => {
    h = await harness();
    h.api.tokens.set('tok-1', h.session('r1', 1));
    h.store.leases.add('r1');
    const page = await h.connect();
    page.send({ t: 'auth', token: 'tok-1' });
    await h.neko.got.next((e) => e.event === 'control/request');
    const candidate = 'candidate:1 1 udp 1 192.0.2.2 50000 typ host';
    h.neko.send(1, 'signal/candidate', { candidate });
    h.neko.send(1, 'signal/provide', { sdp: 'v=0\r\n' });
    await page.got.next((m) => m.t === 'candidate');
    expect(page.got.all.map((m) => m.t).filter((t) => t === 'offer' || t === 'candidate')).toEqual(['offer', 'candidate']);
  });
});

describe('마감 늘리기', () => {
  it('조작만 알리고 heartbeat·커서 이동·다시 붙기는 치지 않는다', async () => {
    h = await harness();
    const page = await h.open('r1', 1, 1);
    page.send({ t: 'ping' });
    page.send({ t: 'move', x: 1, y: 2 });
    await h.neko.got.next((e) => e.event === 'control/move');
    page.ws.close();
    await h.neko.got.next((e) => e.event === 'logout');
    const again = await h.open('r1', 2, 2);
    expect(h.api.activities).toEqual([]);
    h.api.deadline = { remainingMs: 500_000, capped: false };
    again.send({ t: 'down' });
    again.send({ t: 'move', x: 5, y: 5 });
    again.send({ t: 'up' });
    expect(await again.got.next((m) => m.t === 'deadline')).toEqual({ t: 'deadline', remainingMs: 500_000, capped: false });
    expect(h.api.activities).toEqual([{ requestId: 'r1', session: 2, idleMs: expect.any(Number) }]);
  });

  it('0행 답이면 누른 것을 떼고 끊는다', async () => {
    h = await harness();
    const page = await h.open('r1', 1, 1);
    h.api.deadline = null;
    page.send({ t: 'down' });
    await page.got.next((m) => m.t === 'closed' && m.reason === 'closed');
    await h.neko.got.next((e) => e.event === 'logout');
    expect(controls(1)).toEqual(['control/buttondown', 'control/buttonup', 'control/release']);
  });
});

describe('끊기', () => {
  it('lease 가 없어지면 누른 단추·키를 떼고 neko 세션까지 끊는다', async () => {
    h = await harness();
    const page = await h.open('r1', 1, 1);
    page.send({ t: 'keydown', keysym: 0xffe1 });
    page.send({ t: 'down' });
    await h.neko.got.next((e) => e.event === 'control/buttondown');
    h.store.leases.delete('r1');
    await page.got.next((m) => m.t === 'closed');
    await h.neko.got.next((e) => e.event === 'logout');
    expect(controls(1)).toEqual(['control/keydown', 'control/buttondown', 'control/keyup', 'control/buttonup', 'control/release']);
  });

  it('live:kill 이면 끊는다', async () => {
    h = await harness();
    const page = await h.open('r1', 1, 1);
    h.store.publishKill('r1');
    await page.got.next((m) => m.t === 'closed');
    await h.neko.got.next((e) => e.event === 'logout');
  });

  it('끝난(live:kill) 뒤의 조작은 컨테이너로 가지 않는다', async () => {
    h = await harness();
    const page = await h.open('r1', 1, 1);
    h.store.publishKill('r1');
    await page.got.next((m) => m.t === 'closed');
    page.send({ t: 'down' });
    await page.done;
    await h.neko.got.next((e) => e.event === 'logout');
    expect(controls(1)).not.toContain('control/buttondown');
  });

  it('여는 중에 온 live:kill 도 놓치지 않는다', async () => {
    h = await harness();
    const open = h.api.openSession.bind(h.api);
    h.api.openSession = async (req) => {
      const out = await open(req);
      h.store.publishKill('r1');
      return out;
    };
    h.api.tokens.set('tok', h.session('r1', 1));
    h.store.leases.add('r1');
    const page = await h.connect();
    page.send({ t: 'auth', token: 'tok' });
    await page.got.next((m) => m.t === 'closed');
    expect(h.neko.got.all).toEqual([]);
  });

  it('보기를 여는 중에 화면을 닫아도 api 에 알린다', async () => {
    h = await harness();
    const open = h.api.openSession.bind(h.api);
    let release = (): void => {};
    let asked = (): void => {};
    const opening = new Promise<void>((resolve) => (asked = resolve));
    h.api.openSession = async (req) => {
      const out = await open(req);
      asked();
      await new Promise<void>((resolve) => (release = resolve));
      return out;
    };
    h.api.tokens.set('tok', { ...h.session('t1', 1), viewOnly: true });
    // 서버 쪽 끊김 시점을 시험이 정하려고 소켓 없이 붙인다.
    const link = h.hub.accept({ send: () => {}, close: () => {} });
    link.message(JSON.stringify({ t: 'auth', token: 'tok' }));
    await opening;
    link.closed();
    release();
    while (!h.api.lefts.length) await new Promise<void>((r) => setImmediate(r));
    expect(h.api.lefts).toEqual(['t1']);
  });

  it('토큰이 끝났거나 lease 가 없으면 neko 에 붙지 않는다', async () => {
    h = await harness();
    const page = await h.connect();
    page.send({ t: 'auth', token: 'spent' });
    await page.got.next((m) => m.t === 'closed');
    h.api.tokens.set('tok', h.session('r2', 1));
    const other = await h.connect();
    other.send({ t: 'auth', token: 'tok' });
    await other.got.next((m) => m.t === 'closed');
    expect(h.neko.got.all).toEqual([]);
  });

  it('둘째 세션이 첫째를 끊고, 앞 neko 세션을 끊은 뒤에 붙는다. 남은 조작은 먼저 알린다', async () => {
    h = await harness();
    const first = await h.open('r1', 1, 1, { reportEveryMs: 60_000 });
    first.send({ t: 'down' });
    await h.neko.got.next((e) => e.event === 'control/buttondown');
    await h.open('r1', 2, 2);
    expect(await first.got.next((m) => m.t === 'closed')).toEqual({ t: 'closed', reason: 'replaced' });
    await first.done;
    expect(h.api.activities).toMatchObject([{ session: 1 }]);
    const order = h.neko.got.all.map((e) => `${e.who} ${e.event}`);
    expect(order).toContain('1 control/buttonup');
    expect(order.indexOf('1 logout')).toBeLessThan(order.indexOf('2 signal/request'));
  });

  it('앱이 끊기면 누른 것을 떼고, neko 가 끊기면 closed 없이 페이지를 끊는다', async () => {
    h = await harness();
    const page = await h.open('r1', 1, 1);
    page.send({ t: 'down' });
    await h.neko.got.next((e) => e.event === 'control/buttondown');
    page.ws.close();
    await h.neko.got.next((e) => e.event === 'logout');
    expect(controls(1)).toEqual(['control/buttondown', 'control/buttonup', 'control/release']);

    const next = await h.open('r1', 2, 2);
    h.neko.drop(2);
    await next.done;
    expect(next.got.all.some((m) => m.t === 'closed')).toBe(false);
  });
});

describe('공개 면', () => {
  it('Origin 이 다르면 WebSocket 을 거절하고, 페이지에 CSP·헤더를 건다', async () => {
    h = await harness();
    await expect(h.connect({ origin: 'https://evil.example' })).rejects.toThrow('403');
    await expect(h.connect({})).rejects.toThrow('403');
    const res = await fetch(`http://127.0.0.1:${h.port}/s/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'; frame-ancestors 'none'");
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await res.text()).toContain('<video');
    for (const path of ['/s/../package.json', '/internal/live/sessions', '/s/constructor']) {
      expect((await fetch(`http://127.0.0.1:${h.port}${path}`)).status).toBe(404);
    }
  });
});

describe('여러 사람이 동시에', () => {
  it('요청마다 화면과 입력이 따로 가고 한쪽이 열려도 다른 쪽은 이어진다', async () => {
    h = await harness();
    const first = await h.open('r1', 1, 1);
    const second = await h.open('r2', 1, 2);
    first.send({ t: 'keydown', keysym: 0x61 });
    second.send({ t: 'keydown', keysym: 0x62 });
    await h.flushInput(first, 1);
    await h.flushInput(second, 2);
    const typed = (who: number) =>
      h.neko.got.all.filter((e) => e.who === who && e.event === 'control/keydown').map((e) => e.payload?.keysym);
    expect([typed(1), typed(2)]).toEqual([
      [0x61, 0x7e],
      [0x62, 0x7e],
    ]);
    h.neko.send(1, 'signal/provide', { sdp: 'v=0\r\ns=first\r\n', iceservers: [] });
    h.neko.send(2, 'signal/provide', { sdp: 'v=0\r\ns=second\r\n', iceservers: [] });
    const sdp = async (page: typeof first) => await page.got.next((m) => m.t === 'offer' && m.sdp.includes('s='));
    expect(await sdp(first)).toMatchObject({ sdp: expect.stringContaining('s=first') });
    expect(await sdp(second)).toMatchObject({ sdp: expect.stringContaining('s=second') });
  });
});
