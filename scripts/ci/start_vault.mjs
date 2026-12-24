// start_smoke.sh — 비밀번호 보관: 로그인 저장 → 작업 컴퓨터가 채우기 → 접근 기록. api 컨테이너 안에서 돈다.
//   node scripts/ci/start_vault.mjs <api 주소> <로그인 응답 JSON>
import { DEV_SHOP_PASSWORD } from '../../server/apps/api/dist/devShopFixtures.js';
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
const log = await c.vault.log();
check(log.length > 0, '접근 기록이 비었다');
check(![...log, ...c.received].some((t) => t.includes(DEV_SHOP_PASSWORD)), 'api 가 준 글에 비밀번호가 있다');
console.log(`보관: 기록 ${log.length}건`);
await c.vault.off();
c.close();
process.exit(0);
