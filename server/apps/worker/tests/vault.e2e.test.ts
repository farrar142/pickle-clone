// 로그인 e2e(#235): 키 생성 → 로그인 저장 → 가짜 사이트 로그인. 진짜 vault-node 를 띄운 때만 돈다(deploy/vault-node/test.sh).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_SHOP_PASSWORD } from '../../api/src/dev/devShopFixtures.js';
import { createDevice, type Device } from './vaultE2e.device.js';
import { after, explainOnFailure, findText, finished as done_, isState, loginItem as item, play as play_, ref, releases as releases_, traces, useEvents } from './vaultE2e.probe.js';
import { compose, createStack, LOOKALIKE_HOST, PLAIN_HTTP_HOST, SHOP_HOST, type Stack, type Step } from './vaultE2e.stack.js';

const env = process.env;
/** 누가 봐도 가짜인 값(가짜 가게의 시험 비밀번호). 저장·기록·로그·프레임·모델 입력 어디에도 없어야 한다. */
const PASSWORD = DEV_SHOP_PASSWORD;
const USERNAME = 'shopper@example.test';

// ── 대본 ──

let stack: Stack;
const url = (host: string) => `http://${host}:${stack.shopPort}/login`;
const open = (host: string): Step => () => ({ tool: 'browser_open', input: { url: url(host) } });
const read: Step = () => ({ tool: 'browser_read', input: {} });
const fill: Step = (r) => ({ tool: 'vault_fill', input: { refs: [ref(r, 'textbox', '비밀번호')], item: item(r), field: 'password' } });
const typeUser: Step = (r) => ({ tool: 'browser_type', input: { ref: ref(r, 'textbox', '아이디'), text: USERNAME } });
const submit: Step = (r) => ({ tool: 'browser_click', input: { ref: ref(r, 'button', '로그인') } });
const done: Step = () => ({ text: '로그인했어요' });
const fillAndSubmit: Step[] = [typeUser, fill, after('넣었다', submit), read, done];

const play = (device: Device, steps: Step[]) => play_(stack, device, steps, '가게에 로그인해 줘');
const finished = (device: Device, from: number) => done_(stack, device, from);
const releases = (device: Device) => releases_(stack, device);

describe.runIf(env.VAULT_NODE_URL)('로그인 e2e', { timeout: 60_000 }, () => {
  let device: Device;

  beforeAll(async () => {
    stack = await createStack();
    device = await createDevice(stack);
  }, 90_000);
  afterAll(async () => {
    device?.close();
    await stack?.close();
  }, 60_000);

  const explain = () => explainOnFailure(() => stack, () => [PASSWORD]);

  it('키를 만들고 접근을 켠 뒤, 저장한 로그인으로 들어가고 접근 기록이 남는다', async () => {
    explain();
    await device.register();
    await device.turnOn();
    expect(Date.parse((await device.accessUntil())!)).toBeGreaterThan(Date.now());

    const from = await play(device, [open(SHOP_HOST), read, () => ({ tool: 'request_login', input: {} }), after('saved: ', typeUser), fill, after('넣었다', submit), read, done]);
    const card = await device.inputCard(from, 'login');
    await device.saveLogin(card, { site: SHOP_HOST, username: USERNAME, password: PASSWORD });
    await finished(device, from);

    expect(await stack.hits()).toMatchObject({ '/login/ok': 1, '/account': 1 });
    const used = await releases(device);
    expect(used).toHaveLength(1);
    expect(JSON.stringify(used[0])).toContain(`「가게 로그인」 작업에서 ${SHOP_HOST}에 저장한 값을 넣음`);
  });

  it('다음 작업에서는 로그인 화면 없이 이어진다. 쿠키와 localStorage 값은 어디에도 없다', async () => {
    explain();
    // 로그인 상태는 작업이 끝난 뒤 컴퓨터를 내리기 직전에 남는다.
    await stack.launcher.gone();
    const before = await stack.hits();
    const account = `http://${SHOP_HOST}:${stack.shopPort}/account`;
    const from = await play(device, [() => ({ tool: 'browser_open', input: { url: account } }), read, after(USERNAME, done)]);
    await finished(device, from);
    const hits = await stack.hits();
    expect([hits['/account'], hits['/login'], hits['/login/ok']]).toEqual([before['/account']! + 1, before['/login'], before['/login/ok']]);

    // 저장할 때 데이터 키를 만들고 되살릴 때 푼 것이 접근 기록에 남는다.
    const state = (await useEvents(stack, device)).filter(isState);
    expect(state.map((s) => s.t)).toEqual(expect.arrayContaining(['secret_store', 'secret_release']));

    const [token] = stack.shopSessions();
    const places = await traces(stack, device);
    expect(findText(places, token!)).toEqual([]);
    expect(places.objects.length).toBeGreaterThan(0);
  });

  it('이름이 비슷한 사이트와 http 에는 넣지 않는다', async () => {
    explain();
    const from = await play(device, [
      open(LOOKALIKE_HOST),
      read,
      fill,
      after('저장한 사이트의 화면이 아니라서', open(PLAIN_HTTP_HOST)),
      read,
      fill,
      // 마지막 도구가 거절인 채로 끝나면 작업이 실패가 된다.
      after('https 사이트의 화면이 아니라서', read),
      done,
    ]);
    await finished(device, from);
    expect(await releases(device)).toHaveLength(1);
    expect((await stack.hits())['/login/ok']).toBe(1);
  });

  it('접근이 꺼져 있으면 켜 달라고 묻고, 켜면 이어서 들어간다', async () => {
    explain();
    await device.turnOff();
    expect(Date.parse((await device.accessUntil())!)).toBeLessThanOrEqual(Date.now());

    const from = await play(device, [open(SHOP_HOST), read, fill, after('접근이 꺼져 있다', () => ({ tool: 'request_access', input: {} })), after('접근이 켜졌다', read), ...fillAndSubmit]);
    const card = await device.inputCard(from, 'access');
    await device.turnOn();
    await device.completeAccess(card);
    await finished(device, from);
    expect((await stack.hits())['/login/ok']).toBe(2);
  });

  it('노드가 다시 시작하면 접근을 다시 켠 뒤 들어간다', async () => {
    explain();
    compose('restart', 'vault-node');
    // 호스트 포트를 정해 두지 않아 다시 시작하면 바뀔 수 있다.
    stack.gateConfig.nodeUrl = new URL(`http://${compose('port', 'vault-node', '8080')}`);
    for (;;) {
      const res = await fetch(`${stack.gateUrl}/v4/attestation`, { headers: { authorization: `Bearer ${stack.gateTokens.api}` } }).catch(() => null);
      if (res?.ok) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const from = await play(device, [open(SHOP_HOST), read, fill, after('접근이 꺼져 있다', () => ({ tool: 'request_access', input: {} })), after('접근이 켜졌다', read), ...fillAndSubmit]);
    const card = await device.inputCard(from, 'access');
    await device.turnOn();
    await device.completeAccess(card);
    await finished(device, from);
    expect((await stack.hits())['/login/ok']).toBe(3);
    expect(await releases(device)).toHaveLength(3);
  });

  it('비밀번호는 DB·Redis·객체·로그·WS 프레임·모델 요청 어디에도 없다', async () => {
    const places = await traces(stack, device);
    expect(findText(places, PASSWORD)).toEqual([]);
    // 뒤진 곳이 빈 것이 아니다: 아이디와 사이트는 있어야 할 곳에 있다.
    for (const place of ['db', 'app', 'llm'] as const) expect(places[place].join('\n'), place).toContain(USERNAME);
    expect(places.objects.length).toBeGreaterThan(0);
    expect(places.redis.length).toBeGreaterThan(0);
  });
});
