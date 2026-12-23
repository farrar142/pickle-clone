// 아침 브리핑 규칙(#483): 밤사이 메일의 요약과 「아침 브리핑 켜 줘」.
import type { FeatureRule } from './devLlmFeatures.js';

export const briefingRules: FeatureRule = (r, said, system, tools) => {
  if (system.startsWith('너는 아침 브리핑에 넣을')) {
    const content = r.messages.at(-1)?.content;
    const prompt = typeof content === 'string' ? content : (content ?? []).map((b) => (b.type === 'text' ? String(b.text ?? '') : '')).join('\n');
    const subjects = [...prompt.matchAll(/^제목: (.*?)」?$/gm)].slice(0, 5).map((m) => `- ${m[1]} 메일이 왔어요`);
    return [{ type: 'text', text: subjects.join('\n') }];
  }
  if (tools.has('turn_on_briefing') && /브리핑.*(켜|보내)/.test(said)) return [{ type: 'tool_use', name: 'turn_on_briefing', input: { quote: said } }];
  return null;
};
