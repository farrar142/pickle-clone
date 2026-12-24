// 내 PC 규칙(#667): 「PC 에서 `명령` 실행해」 → use_pc → pc_run → 결과를 옮긴다.
import type { FeatureRule } from './devLlmFeatures.js';

const ASK = /PC ?에서 `([^`]+)` ?실행해/;

export const pcRules: FeatureRule = (r, said, _system, tools) => {
  const blocks = r.messages.flatMap((m) => (Array.isArray(m.content) ? m.content.map((b) => ({ role: m.role, ...b }) as Record<string, unknown>) : [{ role: m.role, type: 'text', text: m.content }]));
  const command = ASK.exec(said)?.[1] ?? blocks.map((b) => (b.role === 'user' && b.type === 'text' ? ASK.exec(String(b.text))?.[1] : undefined)).findLast(Boolean);
  if (!command || !tools.has('use_pc')) return null;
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
