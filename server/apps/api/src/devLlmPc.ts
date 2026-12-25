// 내 PC 규칙(#667): 「PC 에서 `명령` 실행해」 → use_pc → pc_run → 결과를 옮긴다.
import type { FeatureRule } from './devLlmFeatures.js';

const ASK = /PC ?에서 `([^`]+)` ?실행해/;

export const pcRules: FeatureRule = (r, said, _system, tools) => {
  const blocks = r.messages.flatMap((m) => (Array.isArray(m.content) ? m.content.map((b) => ({ role: m.role, ...b }) as Record<string, unknown>) : [{ role: m.role, type: 'text', text: m.content }]));
  // 지금 차례(작업이면 작업을 연 때)의 말만 본다. 이력의 앞선 PC 명령이 다음 말이나 다른 작업을 가로채지 않게.
  const firstCall = r.messages.findIndex((m) => Array.isArray(m.content) && m.content.some((c) => (c as { type?: string }).type === 'tool_use'));
  const turn = r.messages.slice(0, firstCall < 0 ? undefined : firstCall).findLast((m) => m.role === 'user');
  const texts = !turn ? [] : Array.isArray(turn.content) ? turn.content.map((c) => String((c as { text?: string }).text ?? '')) : [String(turn.content)];
  const command = ASK.exec(said)?.[1] ?? texts.map((t) => ASK.exec(t)?.[1]).findLast(Boolean);
  if (!command) return null;
  // 자동화를 만든 차례의 명령은 자동화가 할 일이다. 지금 PC 에서 하지 않는다.
  if (blocks.some((b) => b.type === 'tool_use' && b.name === 'create_automation')) return null;
  // PC 를 받지 못한 작업(바깥 신호가 시작한 것)은 그렇게 답한다.
  if (!tools.has('use_pc')) return tools.has('end_declined') ? [{ type: 'text', text: '이 일에서는 PC 를 쓸 수 없어요.' }] : null;
  const called = (name: string) => blocks.find((b) => b.type === 'tool_use' && b.name === name);
  const ran = called('pc_run');
  if (ran) {
    const result = blocks.find((b) => b.type === 'tool_result' && b.tool_use_id === ran.id)?.content;
    const text = typeof result === 'string' ? result : ((result ?? []) as Array<{ text?: string }>).map((b) => b.text ?? '').join('\n');
    // 거절 결과는 모델에게 하는 말이라 옮기지 않는다.
    return [{ type: 'text', text: text.startsWith('사용자가 거절해') ? '말씀대로 실행하지 않았어요.' : `PC 의 답: ${text}` }];
  }
  if (!called('use_pc')) return [{ type: 'tool_use', name: 'use_pc', input: {} }];
  return tools.has('pc_run') ? [{ type: 'tool_use', name: 'pc_run', input: { command, explain: '부탁한 명령' } }] : null;
};
