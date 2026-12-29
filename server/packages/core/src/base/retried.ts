// 한 차례에서 되풀이해 부른 도구의 실패를 가려낸다(명세 06 §4). 요청한 것이 됐으면 「못 했어요」를 내지 않는다.
import type { ChatToolResult } from './feature.js';

/** 도구 호출이 하려던 것. 모르는 것(빈 목록·null)은 무엇과도 맞는다. */
export interface Subject {
  /** 만들기는 도구가 달라도 `create` 다. */
  op: string;
  tool: string;
  words: string[];
  /** 사용자의 말에서 그대로 온 것으로 확인된 글. */
  quotes: string | null;
}

/** 모델이 낸 quotes 가운데 사용자의 말에 있는 것. */
export function saidQuotes(input: unknown, userText: string): string | null {
  const found = (Array.isArray(input) ? input : []).filter((q): q is string => typeof q === 'string' && q.trim() !== '' && userText.includes(q.trim()));
  return found.length > 0 ? found.map((q) => q.trim()).join(' ') : null;
}

const overlap = (a: string, b: string): boolean => a.includes(b) || b.includes(a);

function same(a: Subject, b: Subject, sameRound: boolean): boolean {
  if (a.op !== b.op) return false;
  // 한 응답에 함께 부른 다른 도구는 다른 부탁이다. 뒤 응답의 다른 도구는 같은 말을 옮겼을 때만 고쳐 부른 것이다.
  if (a.tool !== b.tool) return !sameRound && !!a.quotes && !!b.quotes && overlap(a.quotes, b.quotes);
  const words = a.words.length === 0 || b.words.length === 0 || a.words.some((x) => b.words.some((y) => overlap(x, y)));
  return words && (!a.quotes || !b.quotes || overlap(a.quotes, b.quotes));
}

export type RoundResult = ChatToolResult & { round: number };

const made = (r: ChatToolResult): boolean => r.ok && !!r.about && (r.about.op !== 'create' || !!r.noticed);

/** 모델이 말없이 끝낸 차례에 서버가 대신 낼 말. 없으면 undefined. */
export function fallbackOf(results: readonly RoundResult[]): string | undefined {
  const done = results.filter(made);
  const left = results.findLast((r) => r.fallback && !done.some((d) => d !== r && r.about && same(r.about, d.about!, r.round === d.round)));
  if (!left) return undefined;
  // 함께 만든 것이 있으면 만든 것까지 못 했다고 읽히지 않게 말한다.
  return !left.ok && left.partialFallback && done.some((d) => d.about!.op === 'create') ? left.partialFallback : left.fallback;
}
