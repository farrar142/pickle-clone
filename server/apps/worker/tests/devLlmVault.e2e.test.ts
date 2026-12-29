// 가짜 모델 서버(dev-llm)의 로그인·비밀 정보·결제 말을 진짜 api·worker 프로세스와 vault-node 로 잇는다(deploy/vault-node/test.sh).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEV_LLM_API_KEY, startDevLlm } from '../../api/src/dev/devLlm.js';
import { DEV_SHOP_CARD, DEV_SHOP_PASSWORD, DEV_SHOP_TOTP_SECRET, totpCode } from '../../api/src/dev/devShopFixtures.js';
import { createDevice, type Device } from './vaultE2e.device.js';
import { explainOnFailure } from './vaultE2e.probe.js';
import { CARD_CVC, createStack, OTHER_HOST, PAY_HOST, SITE_HOST, type Stack } from './vaultE2e.stack.js';

const env = process.env;
const CARD = { ...DEV_SHOP_CARD, cvc: CARD_CVC };

let stack: Stack;

describe.runIf(env.VAULT_NODE_URL)('가짜 모델 서버의 로그인·결제', { timeout: 60_000 }, () => {
  let device: Device;
  let llm: Awaited<ReturnType<typeof startDevLlm>>;

  beforeAll(async () => {
    stack = await createStack({
      // 결제 화면과 결제 답이 읽기의 기다림 한도(2초)보다 늦게 온다. 그래도 결제는 한 번이다(#346).
      payDelayMs: 2500,
      llm: async (port) => {
        llm = await startDevLlm({ port: 0, shopUrl: `http://${SITE_HOST}:${port}`, otherShopUrl: `http://${OTHER_HOST}:${port}` });
        return { url: llm.url, apiKey: DEV_LLM_API_KEY };
      },
    });
    device = await createDevice(stack);
    await device.register();
    await device.turnOn();
  }, 90_000);
  afterAll(async () => {
    device?.close();
    await stack?.close();
    await llm?.close();
  }, 60_000);

  /** 픽클의 말풍선에 이 말이 올 때까지. */
  const said = (from: number, text: string) => device.frame(from, (f) => f.type === 'message.created' && JSON.stringify(f.payload).includes(text));

  it('2단계 로그인 → 비밀 정보 → 결제를 말 셋으로 끝낸다', async () => {
    explainOnFailure(() => stack, () => [DEV_SHOP_PASSWORD, CARD.number]);

    let from = device.say('인증 앱 계정으로 로그인해 줘');
    await device.saveLogin(await device.inputCard(from, 'login'), { site: SITE_HOST, username: 'totp@example.test', password: DEV_SHOP_PASSWORD });
    await device.handOver((await device.cardState(from, 'code')).requestId, SITE_HOST, totpCode(DEV_SHOP_TOTP_SECRET, Date.now()));
    await said(from, '로그인했어요');
    await device.succeeded(from);

    from = device.say('비밀 정보 와이파이 암호를 한 번만 물어봐');
    await device.handOver((await device.cardState(from, 'secret')).requestId, SITE_HOST, 'fake-wifi-not-real');
    await said(from, '와이파이 암호 받았어요');
    await device.succeeded(from);

    from = device.say('결제해 줘');
    await device.saveCard(await device.inputCard(from, 'card'), CARD);
    const site = await device.cardState(from, 'card_site');
    expect(site.chain).toEqual([SITE_HOST, PAY_HOST]);
    await device.confirmCardSite(site);
    await said(from, '결제했어요');
    await device.succeeded(from);

    expect(await stack.hits()).toMatchObject({ '/login/ok': 1, '/otp/ok': 1, '/pay/ok': 1 });
  });
});
