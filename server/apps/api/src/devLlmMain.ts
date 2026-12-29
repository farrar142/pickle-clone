/** 개발·스테이징용 가짜 모델 서버 실행: `node dist/devLlmMain.js`. */
import { devLlmOptionsFromEnv, startDevLlm } from './dev/devLlm.js';

const o = devLlmOptionsFromEnv(process.env);
if (!o.ok) {
  console.error(o.reason);
  process.exit(1);
}

const llm = await startDevLlm(o.options);
console.log(`[dev-llm] ${llm.url} 에서 뜸(개발·스테이징용)`);
process.on('SIGTERM', () => process.exit(0));
