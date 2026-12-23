// 음성 에이전트(`voice` 명령, 명세 07 §3). `voice` 큐의 통화마다 방에 들어가 듣고 말한다(#511).
import { loadCallSettings } from '@pickle/protocol';

const settings = loadCallSettings(process.env);
console.log(JSON.stringify({ event: 'voice_start', enabled: settings.enabled }));
const keep = setInterval(() => {}, 60_000);
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, () => clearInterval(keep));
