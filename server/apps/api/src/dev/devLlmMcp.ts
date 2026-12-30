// 가짜 MCP(dev-mcp)를 읽고 적는 규칙(명세 18 §9): 회의록을 찾고, 그 결과를 받으면 노트를 적는다.
import type { FeatureRule } from './devLlmFeatures.js';
import type { Block } from './devLlmRules.js';

const ASKED = /노션에서 회의록.*적어/;
const SEARCH = 'mcp__notion__search_notes';
const ADD = 'mcp__notion__add_note';

export const mcpRules: FeatureRule = (r, said, _system, tools): Block[] | null => {
  if (ASKED.test(said) && tools.has(SEARCH)) return [{ type: 'tool_use', name: SEARCH, input: { query: '회의록' } }];
  const last = r.messages.at(-1)?.content;
  if (!Array.isArray(last)) return null;
  const done = new Set(last.filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id));
  const answered = r.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_use' && done.has(b.id)).map((b) => b.name);
  if (answered.includes(ADD)) return [{ type: 'text', text: '노션에 적었어요.' }];
  if (answered.includes(SEARCH) && tools.has(ADD)) return [{ type: 'tool_use', name: ADD, input: { title: '오늘 한 일', text: '10시 회의에서 출시 날짜를 정했다.' } }];
  return null;
};
