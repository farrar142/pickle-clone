// 「내 PC」 확인(#667): 새 사용자가 가짜 PC 를 등록하고 채팅 → 명령 카드 → 결과, 거절, 꺼진 PC 기다림을 돈다.
// 스테이징의 PC_USER_IDS=* 와 초대 코드 하나가 있어야 한다. 사용법은 docs/staging.md.
//   pnpm build && STAGING_URL=… STAGING_INVITES=… node scripts/staging/pc.mjs
import { pairCodeHash } from '../../server/packages/pc-protocol/dist/index.js';
import { FakePc, FakePhone } from '../../server/packages/pc-protocol/dist/testing.js';
import { createClient } from './client.mjs';

const env = process.env;
const API = (env.STAGING_URL ?? '').replace(/\/+$/, '');
if (!API) {
  console.error('STAGING_URL 이 필요하다');
  process.exit(2);
}
const invites = (env.STAGING_INVITES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const signal = AbortSignal.timeout(Number(env.STAGING_DEADLINE_SECONDS || 60) * 1000);
const started = Date.now();

const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

const pc = new FakePc();
let c = null;
try {
  c = await createClient({ api: API, sub: `${env.STAGING_USER_PREFIX || 'check'}-pc-${started.toString(36)}`, invites, signal });
  await c.call('GET', '/v1/pcs').catch(() => {
    throw new Error('PC 기능이 꺼져 있다(스테이징의 PC_USER_IDS)');
  });

  const phone = new FakePhone('점검');
  const pairing = await pc.startPairing(API);
  const found = await c.call('POST', '/v1/pcs/pair/lookup', { codeHash: pairCodeHash(pairing.code) });
  await c.call('POST', '/v1/pcs/pair/confirm', phone.confirm(pairing.code, found, '점검', 'ask_when_needed'));
  pc.register(await pairing.poll());
  await pc.connect();
  const commands = async () => (await c.call('GET', `/v1/pcs/${pairing.pcId}/commands`)).items;

  /** 말 하나로 작업을 열고, 그 작업의 `match` 인 PC 카드를 받는다. */
  async function open(word) {
    const from = c.say(`PC 에서 \`echo ${word}\` 실행해`);
    const task = await c.created(from, 'task-card', () => true, `${word} 작업`);
    const next = (at, match, what) => c.own(at, task.cardId, (p) => p.bundleRef.startsWith('permission-card@') && match(p.state), what);
    return { word, taskCardId: task.cardId, from, next };
  }
  const approve = async (card) => {
    const { requestId, pc: request } = card.state;
    const { signature } = phone.approve(request.pcId, request, request);
    await c.call('POST', `/v1/pc/approvals/${requestId}`, { nonce: request.nonce, signature });
  };
  const command = async (task) => {
    const card = await task.next(task.from, (s) => s.pc?.tool === 'pc_run', `${task.word} 명령 카드`);
    check(card.state.pc.input.command === `echo ${task.word}`, `카드의 명령이 다르다: ${card.state.pc.input.command}`);
    return card;
  };
  const ran = async (task, outcome) => {
    const state = await c.finished(task.taskCardId);
    check(state.status === 'succeeded', `${task.word} 작업 ${state.status}`);
    const rows = (await commands()).filter((r) => r.detail === `echo ${task.word}`);
    check(rows.length === 1 && rows[0].outcome === outcome, `${task.word} 기록: ${rows.map((r) => r.outcome).join() || '없음'}(${outcome} 여야 한다)`);
  };

  const yes = await open('approved');
  await approve(await command(yes));
  await ran(yes, 'approved');
  await c.next(yes.from, (f) => f.type === 'message.created' && JSON.stringify(f.payload).includes('가짜 PC 에서 실행: echo approved'), '실행 결과의 답');
  console.log('됨    채팅 → 명령 카드 → 결과');

  const no = await open('rejected');
  c.answer((await command(no)).state.requestId, 'deny');
  await ran(no, 'rejected');
  console.log('됨    거절');

  await pc.disconnect();
  const off = await open('offline');
  const waiting = await off.next(off.from, (s) => s.options.some((o) => o.id === 'stop'), '꺼짐 카드');
  await pc.connect();
  await c.until(waiting.cardId, (s) => s.status === 'answered', '켜진 것을 알아챔');
  await approve(await command(off));
  await ran(off, 'approved');
  console.log('됨    꺼진 PC 를 기다렸다가 이어 감');
  console.log(`됨: 모두 ${((Date.now() - started) / 1000).toFixed(1)}초`);
} catch (e) {
  console.log(`안 됨: ${signal.aborted ? `시간 한도: ${e.message}` : e.message}`);
  process.exitCode = 1;
} finally {
  // 점검 PC 를 남기지 않는다.
  await pc.disconnect();
  if (c && pc.registration) await c.call('DELETE', `/v1/pcs/${pc.registration.pcId}`).catch(() => {});
  c?.close();
}
process.exit();
