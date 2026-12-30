// 도구 호출·결과 꼴의 글은 답으로 내지 않는다. 모델의 답이 나오는 한 곳(`loop.ts`)에서 거른다.

/** 줄 머리의 꾸밈. */
const LEAD = '^[\\s*_>「"\'`(]*';
/** 「[Tool result: …」·「[도구 호출: …」. 「[Tool use guide](주소)」 같은 링크의 글은 아니다. */
const BRACKET = new RegExp(`${LEAD}\\[\\s*(?:(?:tool|function)[ _-]?(?:results?|calls?|use|response|output)(?=\\s*[:\\]]|\\s+(?:for|from)\\b)|도구\\s*(?:결과|호출)(?=\\s*[:\\]]))(?![^\\]\\n]*\\]\\()`, 'i');
const TAG = new RegExp(`${LEAD}<(tool_result|tool_use|tool_call|function_calls|function_results|invoke)\\b`, 'i');
const CLOSING = new RegExp(`${LEAD}</(?:tool_result|tool_use|tool_call|function_calls|function_results|invoke|parameter)>`, 'i');
/** 아직 꼴인지 알 수 없는 줄 앞부분. */
const PARTIAL = new RegExp(`${LEAD}(?:\\[[^\\]\\n]{0,20}|<[^>\\n]{0,20})?$`);
/** 사용자가 그런 글을 말했으면(옮겨 달라·설명해 달라) 그대로 둔다. */
const QUOTED = /(?:tool|function)[ _-]?(?:results?|calls?|use|response|output)|function_(?:calls|results)|<invoke|도구\s*(?:결과|호출)/i;

/** 지우는 중인 덩어리: 덜 닫힌 JSON 의 괄호 수나 닫아야 할 태그. */
type Block = { depth: number } | { tag: string } | null;

const depthOf = (line: string): number => (line.match(/[{[]/g)?.length ?? 0) - (line.match(/[}\]]/g)?.length ?? 0);

/** 줄 하나를 지울지와, 다음 줄로 이어지는 덩어리. */
function classify(line: string, block: Block): { drop: boolean; block: Block } {
  if (block) {
    // 빈 줄이면 덩어리가 끝난다.
    if (!line.trim()) return { drop: false, block: null };
    if ('tag' in block) return { drop: true, block: line.toLowerCase().includes(`</${block.tag}>`) ? null : block };
    const depth = block.depth + depthOf(line);
    return { drop: true, block: depth > 0 ? { depth } : null };
  }
  const tag = TAG.exec(line)?.[1]?.toLowerCase();
  if (tag) return { drop: true, block: line.toLowerCase().includes(`</${tag}>`) || line.includes('/>') ? null : { tag } };
  if (CLOSING.test(line)) return { drop: true, block: null };
  if (!BRACKET.test(line)) return { drop: false, block: null };
  const depth = depthOf(line);
  return { drop: true, block: depth > 0 ? { depth } : null };
}

export function withoutToolTalk(text: string, said: string): string {
  if (QUOTED.test(said)) return text;
  let block: Block = null;
  let dropped = false;
  const kept = text.split('\n').filter((line) => {
    const r = classify(line, block);
    block = r.block;
    dropped ||= r.drop;
    return !r.drop;
  });
  return dropped ? kept.join('\n').replace(/\n{3,}/g, '\n\n').trim() : text;
}

/** 흘려 내는 글의 [withoutToolTalk]: 꼴일 수 있는 줄 머리는 아닌 것을 알 때까지 잡아 둔다. */
export function toolTalkGate(said: string, emit: (chunk: string) => void): { push(delta: string): void; end(): void } {
  if (QUOTED.test(said)) return { push: emit, end: () => {} };
  let held = '';
  /** 이 줄은 내보내기로 했다. */
  let passing = false;
  let block: Block = null;
  const line = (text: string, newline: string) => {
    const r = classify(text, block);
    block = r.block;
    if (!r.drop) emit(text + newline);
  };
  const push = (delta: string): void => {
    const at = delta.indexOf('\n');
    const head = at < 0 ? delta : delta.slice(0, at);
    if (passing) {
      emit(at < 0 ? head : `${head}\n`);
    } else {
      held += head;
      if (at >= 0) line(held, '\n');
      else if (!block && !PARTIAL.test(held) && !BRACKET.test(held) && !TAG.test(held) && !CLOSING.test(held)) {
        emit(held);
        passing = true;
        held = '';
      }
    }
    if (at < 0) return;
    held = '';
    passing = false;
    push(delta.slice(at + 1));
  };
  return {
    push,
    end() {
      if (held) line(held, '');
      held = '';
      passing = false;
      block = null;
    },
  };
}
