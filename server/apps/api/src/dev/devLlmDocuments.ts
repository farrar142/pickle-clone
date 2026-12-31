// 문서 만들기 규칙(스테이징 항목 19). 「문서 시험 <형식>」 에 그 형식의 문서를, 「그림 시험」·「… 그림 만들어 줘」 에 시험용 그림을 만든다.
import type { FeatureRule } from './devLlmFeatures.js';

const ASK = /문서 시험 (docx|xlsx|pptx|pdf)/;
const PICTURE = /그림 시험|그림 (?:한 장 )?(?:만들어|그려) ?줘/;
const TITLE = '회의 안건';
const LINE = '会議の議題';

const content = (format: string) =>
  format === 'pptx'
    ? { slides: [{ title: TITLE, bullets: [LINE] }] }
    : format === 'xlsx'
      ? { sheets: [{ name: TITLE, rows: [[TITLE], [LINE]] }] }
      : { blocks: [{ type: 'heading', level: 1, text: TITLE }, { type: 'paragraph', text: LINE }] };

export const documentRules: FeatureRule = (r, said, _system, tools) => {
  if (!tools.has('make_document') && !tools.has('make_image')) return null;
  const last = r.messages.at(-1)?.content;
  if (Array.isArray(last)) {
    const ids = new Set(last.filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id));
    const made = (name: string) => r.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_use' && b.name === name && ids.has(b.id)));
    if (made('make_document')) return [{ type: 'text', text: '문서를 만들어 보관함에 남겼어요.' }];
    if (made('make_image')) return [{ type: 'text', text: '시험용 단색 그림이에요. 실제 그림 만들기는 아직 연결되지 않았어요.' }];
  }
  if (tools.has('make_image') && PICTURE.test(said ?? '')) return [{ type: 'tool_use', name: 'make_image', input: { prompt: said } }];
  if (!tools.has('make_document')) return null;
  const format = ASK.exec(said)?.[1];
  return format ? [{ type: 'tool_use', name: 'make_document', input: { format, title: `문서 시험 ${format}`, content: content(format) } }] : null;
};
