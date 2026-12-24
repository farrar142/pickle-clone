// start_smoke.sh — 직접 조작·통화·연습 전화. 러너에서 돈다(server 를 pnpm build 하고 Chromium 을 받아 둔 곳).
//   node scripts/ci/start_media.mjs <api 주소> <로그인 응답 JSON> <가짜 가게 주소> <live 공개 주소>
// 진짜 live·coturn·livekit·CPU 음성 관문을 거친다. 모델만 연습용이다.
import { disposeRtc, voiceCall } from '../staging/call.mjs';
import { createClient } from '../staging/client.mjs';
import { practiceCall } from '../staging/phone.mjs';
import { takeover } from '../staging/takeover.mjs';

const [api, session, shop, live] = process.argv.slice(2);
// 전체 한도. 그 안에서는 사건을 기다린다.
const signal = AbortSignal.timeout(300_000);
const client = () => createClient({ api, sub: 'ci', session: JSON.parse(session), signal });

console.log(`직접 조작: ${await takeover({ client, shop, live, signal, pageOptions: { ignoreHTTPSErrors: true } })}`);
const c = await client();
for (const [name, work] of [
  ['통화', () => voiceCall({ client: c, signal, say: false })],
  ['연습 전화', () => practiceCall({ client: c, signal, run: 'ci' })],
]) {
  const { skip, note } = await work();
  if (skip) throw new Error(`${name}: ${skip}`);
  console.log(`${name}: ${note}`);
}
await disposeRtc();
process.exit(0);
