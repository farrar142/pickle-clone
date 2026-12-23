/**
 * 실제 키로만 볼 수 있는 것을 한 번에 확인한다(모델 호출 3번, 값은 지어낸 것만). 답의 품질은 보지 않는다.
 * `GEMINI_API_KEY=… node server/packages/agent/dist/geminiCheck.js`
 */
import type { ModelMessage, ToolSet } from 'ai';
import { cardToolSet } from './cards.js';
import { loadLlmConfig } from './config.js';
import { describeFailure } from './failure.js';
import { geminiProvider } from './gemini.js';
import { runAgentStep, suggestTaskTitle, toolResultMessage } from './loop.js';
import { permissionToolSet } from './permission.js';
import { createModelRouter, pickRouter } from './router.js';
import { settingToolSet } from './settings.js';
import { computerToolSet } from './tools.js';
import { vaultTurnToolSet } from './vault.js';

/** 1x1 흰 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64');

const provider = geminiProvider({ ...process.env, GEMINI_USER_IDS: '*' }, {});
if (!provider) {
  console.error('GEMINI_API_KEY 가 비어 있다');
  process.exit(1);
}
const { router } = pickRouter(createModelRouter(loadLlmConfig({}), { providers: [provider], log: (l) => console.log(l) }), 'check');
const tools: ToolSet = { ...computerToolSet(), ...permissionToolSet(), ...vaultTurnToolSet(), ...settingToolSet(), ...cardToolSet() };
const system = '도구를 시험하는 중이다. 시키는 도구를 그대로 부른다.';
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? '확인' : '실패'}: ${what}`);
  if (!ok) process.exitCode = 1;
};

try {
  check((await suggestTaskTitle(router, '이번 말: 내일 서울 날씨 알려 줘')) !== '', '가벼운 모델의 제목');
  const messages: ModelMessage[] = [{ role: 'user', content: 'browser_screenshot 과 browser_read 를 지금 한 번에 둘 다 불러.' }];
  const first = await runAgentStep({ router, system, messages, tools });
  check(first.calls.length > 0, `도구 스키마 수용·도구 호출 ${first.calls.length}개(2개면 동시 호출)`);
  // 저장했다가 재개하는 것처럼 JSON 을 거친다.
  const saved = JSON.parse(JSON.stringify([...messages, ...first.responseMessages])) as ModelMessage[];
  const results = first.calls.map((call) => ({ call, ok: true, text: '연습용 화면: 흰 바탕', ...(call.name === 'browser_screenshot' ? { image: { data: PNG, mime: 'image/png' } } : {}) }));
  const second = await runAgentStep({ router, system, messages: [...saved, toolResultMessage(results)], tools });
  check(second.text !== '' || second.calls.length > 0, '저장한 thought signature·도구 결과·스크린샷 뒤의 다음 답');
} catch (e) {
  console.error(JSON.stringify(describeFailure(e)));
  process.exit(1);
}
