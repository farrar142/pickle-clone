/**
 * 실제 기계로만 볼 수 있는 것을 한 번에 확인한다(도구 호출 두 바퀴·화면 사진 한 장·구조화 출력 한 번, 값은 지어낸 것만). 답의 품질은 보지 않는다.
 * `LOCAL_MODEL_URL=… node server/packages/agent/dist/localCheck.js`
 */
import { generateText, jsonSchema, Output, type ModelMessage, type ToolSet } from 'ai';
import { cardToolSet } from './cards.js';
import { loadLlmConfig } from './config.js';
import { describeFailure } from './failure.js';
import { runAgentStep, toolResultMessage, type AgentStep } from './loop.js';
import { localProvider } from './ollama.js';
import { permissionToolSet } from './permission.js';
import { createModelRouter, pickRouter } from './router.js';
import { settingToolSet } from './settings.js';
import { computerToolSet } from './tools.js';
import { vaultTurnToolSet } from './vault.js';

/** 1x1 흰 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64');

const provider = localProvider({ ...process.env, LOCAL_MODEL_USER_IDS: '*' }, {});
if (!provider) {
  console.error('LOCAL_MODEL_URL 이 비어 있다');
  process.exit(1);
}
const { router } = pickRouter(createModelRouter(loadLlmConfig({}), { providers: [provider], log: (l) => console.log(l) }), 'check');
const tools: ToolSet = { ...computerToolSet(), ...permissionToolSet(), ...vaultTurnToolSet(), ...settingToolSet(), ...cardToolSet() };
const system = '도구를 시험하는 중이다. 시키는 도구를 그대로 부른다.';
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? '확인' : '실패'}: ${what}`);
  if (!ok) process.exitCode = 1;
};
const answer = (step: AgentStep) =>
  toolResultMessage(step.calls.map((call) => ({ call, ok: true, text: '연습용 화면: 흰 바탕', ...(call.name === 'browser_screenshot' ? { image: { data: PNG, mime: 'image/png' } } : {}) })));

try {
  const messages: ModelMessage[] = [{ role: 'user', content: 'browser_screenshot 도구를 지금 불러.' }];
  const first = await runAgentStep({ router, system, messages, tools });
  check(first.calls.length > 0, `첫 도구 호출(${first.calls.map((c) => c.name).join(', ')})`);
  messages.push(...first.responseMessages, answer(first), { role: 'user', content: '이번에는 browser_read 도구를 불러.' });
  const second = await runAgentStep({ router, system, messages, tools });
  check(second.calls.length > 0, `화면 사진을 받은 뒤 둘째 도구 호출(${second.calls.map((c) => c.name).join(', ')})`);
  messages.push(...second.responseMessages, answer(second));
  const third = await runAgentStep({ router, system, messages, tools });
  check(third.text !== '' || third.calls.length > 0, '둘째 도구 결과 뒤의 다음 답');
  const shaped = await generateText({
    model: router.model('light'),
    prompt: '지어낸 가게 하나의 이름과 가격을 JSON 으로 쓴다.',
    output: Output.object({ schema: jsonSchema<{ name: string; price: number }>({ type: 'object', properties: { name: { type: 'string' }, price: { type: 'number' } }, required: ['name', 'price'], additionalProperties: false }) }),
  });
  check(typeof shaped.output.name === 'string' && typeof shaped.output.price === 'number', '구조화 출력');
} catch (e) {
  console.error(JSON.stringify(describeFailure(e)));
  process.exit(1);
}
