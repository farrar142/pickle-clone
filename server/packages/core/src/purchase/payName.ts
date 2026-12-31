/** 결제 후보와 접근성 줄을 읽는다. */
import { MONEY_WORDS } from '@pickle/protocol';

export const hasMoneyWord = (text: string): boolean => MONEY_WORDS.some(([words]) => words.test(text));

/** 접근성 트리 한 줄의 이름. 없으면 빈 글. */
export const nameOf = (line: string): string => (/^-?\s*[\w-]+\s+"((?:[^"\\]|\\.)*)"/.exec(line)?.[1] ?? /\]:\s*(.+)$/.exec(line)?.[1] ?? '').trim();

/** `: ` 가 든 이름의 줄은 통째로 작은따옴표에 싸여 온다. */
export const unquoteLine = (line: string): string => line.replace(/^(-\s*)'(.*)'(:.*)?$/, (_, dash: string, inner: string, rest?: string) => `${dash}${inner.replaceAll("''", "'")}${rest ?? ''}`);

/** 모델이 마지막으로 본 트리에서 [ref] 가 그 요소 자리에 적힌 줄. 본문 글에 섞인 [ref=…] 는 세지 않는다. */
export function elementLine(seen: unknown, ref: string): string | null {
  if (typeof seen === 'string') {
    if (!/^[\w-]+$/.test(ref)) return null;
    const at = new RegExp(`^-\\s*[\\w-]+(?:\\s+"(?:[^"\\\\]|\\\\.)*")?(?:\\s+\\[[^\\]]*\\])*?\\s+\\[ref=${ref}\\]`);
    return seen.split('\n').map((l) => unquoteLine(l.trim())).findLast((l) => at.test(l)) ?? null;
  }
  if (!seen || typeof seen !== 'object') return null;
  for (const v of Object.values(seen).reverse()) {
    const found = elementLine(v, ref);
    if (found) return found;
  }
  return null;
}
