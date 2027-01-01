// 그림 고치기 규칙(명세 21 §16.6). 대화에 보인 그림의 id 를 이력에서 읽고, 없으면 보관함에서 찾는다.
import type { FeatureRule } from './devLlmFeatures.js';

const ASK = /(?:그림|사진|배경).*(?:고쳐|바꿔|지워)/;
const LATEST = /방금|마지막|이 (?:그림|사진)/;
const SHOWN = /^\[(?:첨부\]|첨부 내용\]|기록\] 그림) .*?\(([0-9a-f]{8}-[0-9a-f-]{27})\)/gm;
const LISTED = /^- fileId=([0-9a-f-]{36}) /gm;

const textsOf = (content: unknown): string[] =>
  typeof content === 'string'
    ? [content]
    : Array.isArray(content)
      ? content.flatMap((b: { type?: string; text?: unknown; content?: unknown }) => (b.type === 'text' ? [String(b.text)] : b.type === 'tool_result' ? textsOf(b.content) : []))
      : [];

export const imageRules: FeatureRule = (r, said, _system, tools) => {
  const last = r.messages.at(-1)?.content;
  const results = Array.isArray(last) ? last.filter((b) => b.type === 'tool_result') : [];
  const calledAs = (id: unknown) => {
    for (const m of r.messages) if (Array.isArray(m.content)) for (const b of m.content) if (b.type === 'tool_use' && b.id === id) return String(b.name);
    return '';
  };
  const answered = results.map((b) => ({ name: calledAs(b.tool_use_id), text: textsOf(b.content).join('\n') }));
  const edited = answered.find((a) => a.name === 'edit_image');
  if (edited) return [{ type: 'text', text: edited.text.includes('단색 시험용') ? '시험용 단색 그림이에요. 실제 그림 고치기는 아직 연결되지 않았어요.' : '지금은 고칠 수 없어요.' }];
  const listed = answered.find((a) => a.name === 'list_images');
  const asked = listed ? r.messages.flatMap((m) => (m.role === 'user' ? textsOf(m.content) : [])).findLast((t) => ASK.test(t)) : said;
  if (!tools.has('edit_image') || !asked || !ASK.test(asked)) return null;
  const ids = listed
    ? [...listed.text.matchAll(LISTED)].map((m) => m[1]!).reverse()
    : [...new Set(r.messages.flatMap((m) => textsOf(m.content)).flatMap((t) => [...t.matchAll(SHOWN)].map((m) => m[1]!)))];
  if (!ids.length) return listed ? [{ type: 'text', text: '고칠 그림이 없어요. 그림을 첨부해 주세요.' }] : [{ type: 'tool_use', name: 'list_images', input: {} }];
  if (ids.length > 1 && !LATEST.test(asked)) return [{ type: 'text', text: '어느 그림을 고칠까요?' }];
  return [{ type: 'tool_use', name: 'edit_image', input: { fileId: ids.at(-1)!, prompt: asked } }];
};
