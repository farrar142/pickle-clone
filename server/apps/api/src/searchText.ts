import { maskSecrets } from '@pickle/protocol';
// 검색 결과 줄의 글(명세 16 §4). 가린 뒤에 자른다: 자른 뒤에 가리면 번호의 일부가 남는다.
const BEFORE = 20;
const LENGTH = 80;

/** 첫 낱말 앞뒤 한 줄. 낱말이 없거나 가려졌으면 앞에서부터. */
export function snippetOf(text: string, words: string[]): string {
  const line = maskSecrets(text.normalize('NFC')).replace(/\s+/g, ' ').trim();
  const found = words[0] ? line.toLowerCase().indexOf(words[0].toLowerCase()) : -1;
  const start = Math.max(0, found - BEFORE);
  const end = start + LENGTH;
  return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`;
}

export { maskSecrets };
