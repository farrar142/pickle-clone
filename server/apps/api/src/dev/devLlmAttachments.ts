// 실린 첨부(명세 15 §3.5): 스텁은 사진·문서를 읽지 않고 이름과 개수를 되돌려 말한다.
import type { FeatureRule } from './devLlmFeatures.js';

export const attachmentRules: FeatureRule = (r) => {
  const last = r.messages.at(-1);
  if (last?.role !== 'user' || typeof last.content === 'string') return null;
  const names = last.content.flatMap((b) => (b.type === 'text' ? (/^\[첨부 내용\] (.*) \([0-9a-f-]{36}\)$/m.exec(String(b.text))?.[1] ?? []) : []));
  return names.length > 0 ? [{ type: 'text', text: `첨부 ${names.length}개를 받았어요: ${names.join(', ')}` }] : null;
};
