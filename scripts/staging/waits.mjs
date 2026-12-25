// 멈춘 작업을 새로 배포한 뒤 잇는지 확인한다(#939, 작업 엔진 설계 §11). 가짜 모델·가짜 가게·가짜 IdP 앞에서만 돈다. 사용법은 docs/staging.md.
//   pnpm build && STAGING_URL=… STAGING_INVITES=… node scripts/staging/waits.mjs make
//     && (스테이징 worker 를 다시 띄운다) && STAGING_URL=… node scripts/staging/waits.mjs answer
import { createPrivateKey } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEV_ORDER_ITEM_LABEL, DEV_SHOP_PASSWORD, DEV_SHOP_TOTP_SECRET, totpCode } from '../../server/apps/api/dist/devShopFixtures.js';
import { pairCodeHash } from '../../server/packages/pc-protocol/dist/index.js';
import { FakePc, FakePhone } from '../../server/packages/pc-protocol/dist/testing.js';
import { createClient } from './client.mjs';

const env = process.env;
const mode = process.argv[2];
if (!['make', 'answer'].includes(mode) || !env.STAGING_URL) {
  console.error('STAGING_URL=… node scripts/staging/waits.mjs make|answer');
  process.exit(2);
}
const API = env.STAGING_URL.replace(/\/+$/, '');
const PREFIX = env.STAGING_USER_PREFIX || 'check';
const FILE = env.STAGING_WAITS_FILE || join(tmpdir(), `pickle-staging-waits-${PREFIX}.json`);
const invites = (env.STAGING_INVITES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const signal = AbortSignal.timeout(Number(env.STAGING_DEADLINE_SECONDS || 150) * 1000);
const DONE = new Set(['succeeded', 'failed']);

const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

const client = (name) => createClient({ api: API, sub: `${PREFIX}-wait-${name}`, invites, signal, keep: mode === 'answer' });

/** 카드의 상태가 `wanted` 가운데 하나가 될 때까지. 이 연결 앞에 만든 카드라 patch 를 기다리고 지금 상태를 읽는다. */
async function settled(c, cardId, wanted = DONE) {
  const patched = c.next(0, (f) => f.type === 'card.patch' && f.payload.cardId === cardId && f.payload.ops.some((o) => o.path === '/status' && wanted.has(o.value)), '카드 상태');
  patched.catch(() => {});
  const now = await c.card(cardId);
  if (wanted.has(now.status)) return now;
  await patched;
  return c.card(cardId);
}

/** 멈춰 있어야 할 카드의 지금 상태. */
async function open(c, cardId) {
  const state = await c.card(cardId);
  check(state.status === 'open', `멈춰 둔 카드가 ${state.status} 다`);
  return state;
}

/** 말 하나로 작업을 열고, 멈추는 카드를 받는다. */
async function paused(c, line, title, bundle, match = () => true) {
  const from = c.say(line);
  const task = await c.created(from, 'task-card', (s) => s.title.includes(title), `${title} 작업`);
  const card = await c.own(from, task.cardId, (p) => p.bundleRef.startsWith(`${bundle}@`) && match(p.state), `${title} 의 ${bundle}`);
  return { taskCardId: task.cardId, cardId: card.cardId, state: card.state };
}

const order = (c, item) =>
  paused(c, `${item} 주문해 줘`, item, 'permission-card', (s) => s.rows.some((r) => r.label === DEV_ORDER_ITEM_LABEL && r.value === item));

async function succeeded(c, wait) {
  const state = await settled(c, wait.taskCardId);
  check(state.status === 'succeeded', `작업 ${state.status}`);
  return state;
}

// ── 대기 종류. make 가 낸 값을 파일에 적고 answer 가 읽는다. ──

const kinds = {
  '허락 카드: 승인과 거절 뒤 계속': {
    name: 'card',
    async make(c) {
      return { approve: await order(c, '쿠키 세트 1개'), decline: await order(c, '차 3개') };
    },
    async answer(c, { approve, decline }) {
      const [yes, no] = [await open(c, approve.cardId), await open(c, decline.cardId)];
      c.answer(yes.requestId, yes.options[0].id);
      c.answer(no.requestId, no.options.at(-1).id);
      const [bought, skipped] = await Promise.all([succeeded(c, approve), succeeded(c, decline)]);
      check(bought.receipts?.length === 1, `승인한 주문의 영수증 ${bought.receipts?.length ?? 0}개`);
      check(!skipped.receipts?.length, '거절한 것이 주문됐다');
    },
  },
  '입력 카드: 로그인과 값 가리기': {
    name: 'login',
    async make(c) {
      // 새 키를 올리면 저장한 로그인이 지워져 다시 입력 카드가 뜬다.
      await c.vault.open();
      const wait = await paused(c, '인증 앱 계정으로 로그인해 줘', '로그인', 'vault-card', (s) => s.form === 'login');
      await c.vault.off();
      return wait;
    },
    async answer(c, wait) {
      const first = await open(c, wait.cardId);
      await c.vault.open();
      const from = c.frames.length;
      await c.vault.saveLogin(first.requestId, { site: first.site, username: 'totp@example.test', password: DEV_SHOP_PASSWORD });
      const code = (await c.own(from, wait.taskCardId, (p) => p.bundleRef.startsWith('vault-card@') && p.state.form === 'code', '인증번호 카드')).state;
      const value = totpCode(DEV_SHOP_TOTP_SECRET, Date.now());
      await c.vault.handOver(code.requestId, first.site, value);
      await succeeded(c, wait);
      await c.call('GET', '/v1/messages?limit=100');
      const seen = c.received.join('\n');
      for (const [what, secret] of [['비밀번호', DEV_SHOP_PASSWORD], ['2단계 키', DEV_SHOP_TOTP_SECRET]]) check(!seen.includes(secret), `${what}가 api 의 답에 섞였다`);
      check(!new RegExp(`(?<![0-9a-f])${value}(?![0-9a-f])`, 'i').test(seen), '인증번호가 api 의 답에 섞였다');
      await c.vault.off();
    },
  },
  '내 PC: 꺼짐 카드': {
    name: 'pc',
    async make(c) {
      const { items: left } = await c.call('GET', '/v1/pcs');
      for (const { id } of left) await c.call('DELETE', `/v1/pcs/${id}`);
      const pc = new FakePc();
      const phone = new FakePhone('점검');
      const pairing = await pc.startPairing(API);
      const found = await c.call('POST', '/v1/pcs/pair/lookup', { codeHash: pairCodeHash(pairing.code) });
      await c.call('POST', '/v1/pcs/pair/confirm', phone.confirm(pairing.code, found, '점검', 'ask_when_needed'));
      pc.register(await pairing.poll());
      await pc.connect();
      await pc.disconnect();
      const wait = await paused(c, 'PC 에서 `echo resumed` 실행해', 'resumed', 'permission-card', (s) => s.options.some((o) => o.id === 'stop'));
      // 가짜 PC 와 가짜 폰의 키를 answer 가 다시 쓴다. 점검용이고 answer 가 PC 를 지운다.
      const pem = (key) => key.export({ type: 'pkcs8', format: 'pem' });
      return { ...wait, registration: { ...pc.registration, privateKey: pem(pc.registration.privateKey) }, phoneKey: pem(phone.privateKey) };
    },
    async answer(c, wait) {
      await open(c, wait.cardId);
      const pc = new FakePc();
      pc.register({ ...wait.registration, privateKey: createPrivateKey(wait.registration.privateKey) });
      const phone = Object.assign(new FakePhone('점검'), { privateKey: createPrivateKey(wait.phoneKey) });
      try {
        const from = c.frames.length;
        await pc.connect();
        await settled(c, wait.cardId, new Set(['answered']));
        const card = await c.own(from, wait.taskCardId, (p) => p.bundleRef.startsWith('permission-card@') && p.state.pc?.tool === 'pc_run', '명령 카드');
        const { requestId, pc: request } = card.state;
        const { signature } = phone.approve(request.pcId, request, request);
        await c.call('POST', `/v1/pc/approvals/${requestId}`, { nonce: request.nonce, signature });
        await succeeded(c, wait);
        const { items } = await c.call('GET', `/v1/pcs/${wait.registration.pcId}/commands`);
        check(items.filter((r) => r.detail === 'echo resumed' && r.outcome === 'approved').length === 1, '승인한 명령의 기록이 하나가 아니다');
      } finally {
        await pc.disconnect();
        await c.call('DELETE', `/v1/pcs/${wait.registration.pcId}`).catch(() => {});
      }
    },
  },
  '직접 조작: 내려가면 takeover_lost': {
    name: 'takeover',
    // 넘김 시간은 카드가 뜬 때부터 센다: 다른 대기를 다 만든 뒤에 연다.
    last: true,
    async make(c) {
      return paused(c, '가짜 캡차 열어', '캡차', 'takeover-card');
    },
    async answer(c, wait) {
      const task = await settled(c, wait.taskCardId);
      const { status, doneText } = await c.card(wait.cardId);
      check(doneText !== '시간이 지나 닫았어요', '넘김 시간(TAKEOVER_HOLD_SECONDS)이 지난 뒤에 내렸다. make 부터 한 명령으로 다시 돌린다');
      // `takeover_lost` 로 닫힌 것만 넘김 카드에 이 글이 남는다.
      check(task.status === 'failed' && doneText === '화면이 닫혔어요', `takeover_lost 가 아니다: 작업 ${task.status}, 넘김 카드 ${status}(${doneText})`);
    },
  },
};

const made = mode === 'answer' ? JSON.parse(readFileSync(FILE, 'utf8')) : {};
let failed = false;
const run = async ([title, kind]) => {
  const started = Date.now();
  const spent = () => `${((Date.now() - started) / 1000).toFixed(1)}초`;
  try {
    if (mode === 'answer') check(made[kind.name], 'make 가 만들어 두지 못했다');
    const c = await client(kind.name);
    if (mode === 'make') made[kind.name] = await kind.make(c);
    else await kind.answer(c, made[kind.name]);
    console.log(`됨    ${title} (${spent()})`);
  } catch (e) {
    failed = true;
    console.log(`안 됨 ${title} (${spent()}) — ${signal.aborted ? `시간 한도: ${e.message}` : e.message}`);
  }
};
const all = Object.entries(kinds);
const after = mode === 'make' ? all.filter(([, kind]) => kind.last) : [];
await Promise.all(all.filter((entry) => !after.includes(entry)).map(run));
for (const entry of after) await run(entry);
if (mode === 'make') {
  writeFileSync(FILE, JSON.stringify(made), { mode: 0o600 });
  console.log(`적어 둔 곳: ${FILE}\nworker 를 다시 띄운 뒤 answer 를 돌린다(직접 조작은 넘김 시간 안에)`);
} else if (!failed) rmSync(FILE);
process.exit(failed ? 1 : 0);
