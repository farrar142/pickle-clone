// 문서 만들기 규칙(스테이징 항목 19). 「문서 시험 <형식>」 에 그 형식의 문서를 만든다.
import type { FeatureRule } from './devLlmFeatures.js';

const ASK = /문서 시험 (docx|xlsx|pptx|pdf)/;
const TITLE = '회의 안건';
const LINE = '会議の議題';

const content = (format: string) =>
  format === 'pptx'
    ? { slides: [{ title: TITLE, bullets: [LINE] }] }
    : format === 'xlsx'
      ? { sheets: [{ name: TITLE, rows: [[TITLE], [LINE]] }] }
      : { blocks: [{ type: 'heading', level: 1, text: TITLE }, { type: 'paragraph', text: LINE }] };

export const documentRules: FeatureRule = (r, said, _system, tools) => {
  if (!tools.has('make_document')) return null;
  const last = r.messages.at(-1)?.content;
  if (Array.isArray(last)) {
    const ids = new Set(last.filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id));
    if (r.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_use' && b.name === 'make_document' && ids.has(b.id)))) return [{ type: 'text', text: '문서를 만들어 보관함에 남겼어요.' }];
  }
  const format = ASK.exec(said)?.[1];
  return format ? [{ type: 'tool_use', name: 'make_document', input: { format, title: `문서 시험 ${format}`, content: content(format) } }] : null;
};
