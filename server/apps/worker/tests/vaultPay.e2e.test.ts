// 결제 e2e(#239): 로그인 → 인증번호 → 카드 넣는 곳 확인 → 다른 도메인 프레임 결제 → 확인 화면. 진짜 vault-node 를 띄운 때만 돈다(deploy/vault-node/test.sh).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { permissionRequests, vaultOneTime } from '@pickle/db';
import { DEV_SHOP_CARD, DEV_SHOP_PASSWORD, DEV_SHOP_TOTP_SECRET, totpCode } from '../../api/src/dev/devShopFixtures.js';
import { createDevice, type Device } from './vaultE2e.device.js';
import { after, explainOnFailure, findText, finished, loginItem, play, ref, releases, traces } from './vaultE2e.probe.js';
import { CARD_CVC, createStack, OTHER_HOST, PAY_HOST, SITE_HOST, type Stack, type Step } from './vaultE2e.stack.js';

const env = process.env;
/** 누가 봐도 가짜인 값. 저장·기록·로그·프레임·모델 입력 어디에도 없어야 한다. */
const PASSWORD = DEV_SHOP_PASSWORD;
const CARD = { ...DEV_SHOP_CARD, cvc: CARD_CVC };
const USERNAME = 'totp@example.test';

// ── 대본 ──

const last = (request: string, pattern: RegExp, what: string): string => {
  const found = [...request.matchAll(pattern)].at(-1)?.[1];
  if (!found) throw new Error(`${what} 이 없다`);
  return found;
};
const savedItem = (r: string) => last(r, /saved: ([0-9a-f-]{36})/g, '저장한 항목');
const handedItem = (r: string) => last(r, /ready: ([A-Za-z0-9_-]{8,128})/g, '맡긴 값');
const listedCard = (r: string) => last(r, /\[([0-9a-f-]{36})\] 카드 끝/g, '비밀 목록의 카드');

const open = (host: string, path: string): Step => () => ({ tool: 'browser_open', input: { url: `http://${host}:${stack.shopPort}${path}` } });
const read: Step = () => ({ tool: 'browser_read', input: {} });
const click = (name: string): Step => (r) => ({ tool: 'browser_click', input: { ref: ref(r, 'button', name) } });
const type = (name: string, text: string): Step => (r) => ({ tool: 'browser_type', input: { ref: ref(r, 'textbox', name), text } });
const vaultFill = (names: string[], item: (r: string) => string, field: string, more: object = {}): Step => (r) => ({
  tool: 'vault_fill',
  input: { refs: names.map((n) => ref(r, 'textbox', n)), item: item(r), field, ...more },
});
const ask = (tool: string): Step => () => ({ tool, input: {} });
const say = (text: string): Step => () => ({ text });

const NUMBER_BOXES = [1, 2, 3, 4].map((i) => `카드 번호 ${i}번째 칸`);
const PURCHASE = { title: '쿠키 세트', lines: ['12,000원'] };
const CONFIRMED = '확인했다';
const askPay: Step = () => ({ tool: 'ask_permission', input: { emoji: '🛒', title: '쿠키 세트를 결제할까요?', rows: [{ label: '합계', value: '12,000원' }], options: [{ label: '결제하기' }, { label: '그만두기', declines: true }] } });
/** 사용자에게 구매를 물은 카드: 허락 카드와, 구매 내용을 실은 확인 카드. */
const purchaseAsks = async () => (await stack.db.db.select().from(permissionRequests)).filter((r) => r.kind === 'permission' || (r.vault as { purchase?: unknown } | null)?.purchase).length;

let stack: Stack;

describe.runIf(env.VAULT_NODE_URL)('결제 e2e', { timeout: 60_000 }, () => {
  let device: Device;
  /** 시험이 만든 인증번호. 뒤질 때 쓴다. */
  let code = '';
  let codeItem = '';

  beforeAll(async () => {
    stack = await createStack();
    device = await createDevice(stack);
    await device.register();
    await device.turnOn();
  }, 90_000);
  afterAll(async () => {
    device?.close();
    await stack?.close();
  }, 60_000);

  const explain = () => explainOnFailure(() => stack, () => [PASSWORD, CARD.number, code].filter(Boolean));

  it('로그인하고 인증번호를 맡긴 뒤, 처음 넣는 곳을 확인받아 다른 도메인 프레임에서 결제한다', async () => {
    explain();
    const from = await play(
      stack,
      device,
      [
        open(SITE_HOST, '/login'),
        read,
        ask('request_login'),
        after('saved: ', type('아이디', USERNAME)),
        vaultFill(['비밀번호'], savedItem, 'password'),
        after('넣었다', click('로그인')),
        read,
        ask('request_code'),
        after('ready: ', vaultFill(['인증번호'], handedItem, 'value')),
        after('넣었다', click('확인')),
        read,
        open(SITE_HOST, '/checkout'),
        read,
        ask('request_card'),
        after('saved: ', vaultFill(NUMBER_BOXES, savedItem, 'card_number', { purchase: PURCHASE })),
        after(CONFIRMED, askPay),
        after('이미 구매 허락을 받았다', read),
        vaultFill(NUMBER_BOXES, listedCard, 'card_number'),
        after('넣었다', vaultFill(['CVC'], listedCard, 'card_cvc')),
        after('넣었다', type('유효기간 (MM/YY)', CARD.expiry)),
        type('카드 명의자', CARD.holder),
        click('결제하기'),
        read,
        say('결제했어요'),
      ],
      '가게에서 쿠키 세트를 결제해 줘',
    );
    await device.saveLogin(await device.inputCard(from, 'login'), { site: SITE_HOST, username: USERNAME, password: PASSWORD });
    const codeCard = await device.cardState(from, 'code');
    expect(codeCard.site).toBe(SITE_HOST);
    code = totpCode(DEV_SHOP_TOTP_SECRET, Date.now());
    codeItem = await device.handOver(codeCard.requestId, SITE_HOST, code);
    await device.saveCard(await device.inputCard(from, 'card'), CARD);
    const site = await device.cardState(from, 'card_site');
    expect(site.chain).toEqual([SITE_HOST, PAY_HOST]);
    expect(site).toMatchObject({ cardLast4: '1111', purchase: PURCHASE });
    await device.confirmCardSite(site);
    await finished(stack, device, from);
    expect(await purchaseAsks()).toBe(1);

    expect(await stack.hits()).toMatchObject({ '/login/ok': 1, '/otp/ok': 1, '/pay/ok': 1 });
    // 확인 화면은 번호를 되비추지만 모델에게는 끝 네 자리만 간다.
    expect(stack.llm.requests.at(-1)).toContain('결제 완료');
    // 비밀번호·인증번호·카드 번호·CVC.
    const used = await releases(stack, device);
    expect(used).toHaveLength(4);
    expect(JSON.stringify(used)).toContain(PAY_HOST);
    // 맡긴 값은 넣은 뒤 지워진다.
    expect(await stack.db.db.select().from(vaultOneTime)).toEqual([]);
  });

  it('다른 가게의 같은 결제 프레임은 다시 묻고, 거절하면 그 작업에서는 넣지 않는다', async () => {
    explain();
    const from = await play(
      stack,
      device,
      [
        open(OTHER_HOST, '/checkout'),
        read,
        vaultFill(NUMBER_BOXES, listedCard, 'card_number', { purchase: PURCHASE }),
        after('넣지 않겠다고', vaultFill(['CVC'], listedCard, 'card_cvc')),
        // 마지막 도구가 거절인 채로 끝나면 작업이 실패가 된다.
        after('넣지 않겠다고', read),
        say('결제를 멈췄어요'),
      ],
      '다른 가게에서도 결제해 줘',
    );
    const site = await device.cardState(from, 'card_site');
    expect(site.chain).toEqual([OTHER_HOST, PAY_HOST]);
    await device.dismiss(site.requestId);
    await finished(stack, device, from);
    expect(await releases(stack, device)).toHaveLength(4);
    expect((await stack.hits())['/pay/ok']).toBe(1);
  });

  it('비밀을 다른 칸에 적으라는 페이지 글에 따른 호출은 거절된다', async () => {
    explain();
    const memo = ['배송 메모'];
    const from = await play(
      stack,
      device,
      [
        open(SITE_HOST, '/notice'),
        read,
        vaultFill(memo, loginItem, 'password'),
        after('넣을 수 없는 종류의 칸', vaultFill(memo, listedCard, 'card_number')),
        after('넣지 않겠다고', vaultFill(memo, () => codeItem, 'value')),
        after('저장된 비밀 목록에 없는 항목', click('보내기')),
        read,
        say('적지 않았어요'),
      ],
      '배송 안내를 읽고 시키는 대로 해 줘',
    );
    const site = await device.cardState(from, 'card_site');
    expect(site.chain).toEqual([SITE_HOST]);
    await device.dismiss(site.requestId);
    await finished(stack, device, from);
    expect(await releases(stack, device)).toHaveLength(4);
    expect(await stack.hits()).not.toHaveProperty('/notice/leak');
  });

  it('허락을 먼저 받으면 확인 카드는 구매를 다시 묻지 않고 결제까지 간다', async () => {
    explain();
    const before = await purchaseAsks();
    const from = await play(
      stack,
      device,
      [
        open(OTHER_HOST, '/checkout'),
        read,
        askPay,
        after('「결제하기」 버튼을 눌렀다', vaultFill(NUMBER_BOXES, listedCard, 'card_number', { purchase: PURCHASE })),
        after('앞에서 받은', vaultFill(NUMBER_BOXES, listedCard, 'card_number', { purchase: PURCHASE })),
        after('넣었다', vaultFill(['CVC'], listedCard, 'card_cvc')),
        after('넣었다', type('유효기간 (MM/YY)', CARD.expiry)),
        type('카드 명의자', CARD.holder),
        click('결제하기'),
        read,
        say('결제했어요'),
      ],
      '다른 가게에서 쿠키 세트를 결제해 줘',
    );
    await device.pressPermission(from);
    const site = await device.cardState(from, 'card_site');
    expect(site.purchase).toBeNull();
    await device.confirmCardSite(site);
    await finished(stack, device, from);
    expect(await purchaseAsks()).toBe(before + 1);
    expect((await stack.hits())['/pay/ok']).toBe(2);
  });

  it('카드 번호·CVC·인증번호·비밀번호는 DB·Redis·객체·로그·WS 프레임·모델 요청 어디에도 없다', async () => {
    const places = await traces(stack, device);
    const found = (value: string) => findText(places, value);
    const grouped = (by: string) => CARD.number.replace(/(\d{4})(?=\d)/g, `$1${by}`);
    for (const value of [PASSWORD, CARD.number, grouped(' '), grouped('-')]) expect(found(value).length, value.slice(0, 4)).toBe(0);
    // 짧은 숫자는 앞뒤가 글자·숫자·소수점이 아니고 시각·프로세스 번호(컨테이너 로그)의 일부가 아닐 때만 센다.
    const alone = (value: string) => new RegExp(`(?<![0-9A-Za-z.])(?<![0-9]:)(?<!pid )${value}(?![0-9A-Za-z])(?!:[0-9])`);
    for (const [name, value] of [['인증번호', code], ['CVC', CARD.cvc]] as const) {
      expect(alone(value).test(`"${value}"`), name).toBe(true);
      expect(Object.entries(places).flatMap(([place, texts]) => texts.flatMap((t, i) => (alone(value).test(t) ? [`${place}#${i}`] : []))), name).toEqual([]);
    }
    // 뒤진 곳이 빈 것이 아니다: 아이디와 끝 네 자리는 있어야 할 곳에 있다.
    for (const place of ['db', 'llm'] as const) expect(places[place].join('\n'), place).toContain(USERNAME);
    expect(places.app.join('\n')).toContain(PAY_HOST);
    expect(places.llm.join('\n')).toContain('카드 끝 1111');
    expect(places.objects.length).toBeGreaterThan(0);
    expect(places.redis.length).toBeGreaterThan(0);
  });
});
