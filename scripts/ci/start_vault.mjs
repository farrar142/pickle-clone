// start_smoke.sh — 비밀번호 보관과 가짜 가게: 로그인 저장 → 작업 컴퓨터가 채우기 → 주문 허락 → 결제 → 접근 기록. api 컨테이너 안에서 돈다.
//   node scripts/ci/start_vault.mjs <api 주소> <로그인 응답 JSON>
import { DEV_ORDER_ITEM_LABEL, DEV_SHOP_CARD, DEV_SHOP_PASSWORD } from '../../server/apps/api/dist/dev/devShopFixtures.js';
import { createClient } from '../staging/client.mjs';

const [api, session] = process.argv.slice(2);
// 전체 한도. 그 안에서는 사건을 기다린다.
const c = await createClient({ api, sub: 'ci', session: JSON.parse(session), signal: AbortSignal.timeout(240_000) });
const check = (ok, why) => {
  if (!ok) throw new Error(why);
};

await c.vault.open();
const from = c.say('로그인해 줘');
const task = await c.created(from, 'task-card', () => true, '로그인 작업');
const form = (await c.own(from, task.cardId, (p) => p.bundleRef.startsWith('vault-card@') && p.state.form === 'login', '로그인 카드')).state;
await c.vault.saveLogin(form.requestId, { site: form.site, username: 'shopper@example.test', password: DEV_SHOP_PASSWORD });
console.log('보관: 저장');
const state = await c.finished(task.cardId);
check(state.status === 'succeeded', `작업 ${state.status}`);
await c.next(from, (f) => f.type === 'message.created' && JSON.stringify(f.payload).includes('로그인했어요'), '로그인했어요');
console.log('보관: 채우기');

// 가짜 가게가 센 수. 가게는 compose 안에서 devshop 이다.
const hits = async (path) => (await (await fetch('http://devshop:8091/__hits')).json())[path] ?? 0;

// 주문: 허락 카드 → 허락 → 주문 완료.
const ordering = c.say('머그컵 2개 주문해 줘');
const order = await c.created(ordering, 'task-card', () => true, '주문 작업');
const rowOf = (p) => p.state.rows?.find((r) => r.label === DEV_ORDER_ITEM_LABEL)?.value;
const ask = await c.own(ordering, order.cardId, (p) => p.bundleRef.startsWith('permission-card@') && rowOf(p) === '머그컵 2개', '주문 허락 카드');
check((await hits('/done')) === 0, '허락하기 전에 주문했다');
c.answer(ask.state.requestId, ask.state.options[0].id);
const ordered = await c.finished(order.cardId);
check(ordered.status === 'succeeded' && !ordered.declined && (await hits('/done')) === 1, `주문 작업 ${ordered.status}`);
console.log('가짜 가게: 주문');

// 결제: 카드 저장 → 구매 허락 → 다른 이름의 결제 프레임에 채우기.
const paying = c.say('결제해 줘');
const payment = await c.created(paying, 'task-card', () => true, '결제 작업');
const done = c.until(payment.cardId, (s) => s.status === 'succeeded' || s.status === 'failed', '결제 끝').then(() => null);
done.catch(() => {});
for (let at = paying; ; ) {
  const asked = await Promise.race([done, c.own(at, payment.cardId, () => true, '결제의 카드')]);
  if (!asked) break;
  at = asked.next;
  const s = asked.state;
  if (s.form === 'card') await c.vault.saveCard(s.requestId, DEV_SHOP_CARD);
  else if (s.form === 'card_site') await c.vault.confirmCardSite(s);
  else if (s.form === 'access') await c.vault.completeAccess(s.requestId);
  else if (s.options) c.answer(s.requestId, s.options[0].id);
  else throw new Error(`모르는 카드: ${s.form}`);
}
check((await hits('/pay/ok')) === 1, '결제가 가게에 닿지 않았다');
console.log('가짜 가게: 결제');
const log = await c.vault.log();
check(log.length > 0, '접근 기록이 비었다');
check(![...log, ...c.received].some((t) => t.includes(DEV_SHOP_PASSWORD)), 'api 가 준 글에 비밀번호가 있다');
console.log(`보관: 기록 ${log.length}건`);
await c.vault.off();
c.close();
process.exit(0);
