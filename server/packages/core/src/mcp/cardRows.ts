// 허락 카드의 인자 줄: 도구·인자의 식별자 대신 사용자의 말로 적는다. 값은 하나도 빼지 않는다.
import type { McpTool } from './client.js';

/** 자주 쓰는 인자 이름(소문자, 구분 기호 없이). */
const WORDS: Record<string, string> = {
  title: '제목', subject: '제목', content: '내용', contents: '내용', text: '내용', body: '내용', message: '메시지', description: '설명',
  name: '이름', query: '검색어', q: '검색어', keyword: '검색어', url: '주소', link: '주소', to: '받는 사람', recipient: '받는 사람', recipients: '받는 사람', from: '보내는 사람',
  date: '날짜', time: '시각', start: '시작', starttime: '시작', end: '끝', endtime: '끝', location: '장소', email: '이메일', tags: '태그', channel: '채널', path: '경로',
};

const clip = (text: unknown, max: number): string => (typeof text === 'string' ? [...text.replace(/\s+/g, ' ').trim()].slice(0, max).join('') : '');

function labelOf(tool: McpTool, key: string): string {
  const plain = key.toLowerCase().replace(/[_-]+/g, '');
  if (Object.hasOwn(WORDS, plain)) return WORDS[plain]!;
  const property = (tool.inputSchema.properties as Record<string, { title?: unknown; description?: unknown }> | undefined)?.[key];
  return clip(property?.title, 40) || clip(property?.description, 40) || key.replace(/[_-]+/g, ' ');
}

export function argumentRows(tool: McpTool, args: unknown): Array<{ label: string; value: string }> {
  const seen = new Map<string, number>();
  return Object.entries((args ?? {}) as Record<string, unknown>).map(([key, value]) => {
    const base = labelOf(tool, key);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { label: n > 1 ? `${base} ${n}` : base, value: typeof value === 'string' ? value : JSON.stringify(value) };
  });
}

/** 카드 제목과, 서버가 도구의 이름을 주지 않았을 때의 「하는 일」 줄. */
export function cardHead(server: string, tool: McpTool): { title: string; rows: Array<{ label: string; value: string }> } {
  const named = clip(tool.title, 60) || clip(tool.annotations?.title, 60);
  if (named) return { title: `${server}에서 「${named}」 작업을 할까요?`, rows: [] };
  // 설명도 없으면 무엇을 허락하는지 알 수 있게 이름을 띄어 쓴다.
  const what = clip(tool.description, 200) || tool.name.replace(/[_-]+/g, ' ');
  return { title: `${server}에서 이 작업을 할까요?`, rows: [{ label: '하는 일', value: what }] };
}
