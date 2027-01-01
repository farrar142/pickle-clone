const FENCE = /^```초안[ \t]*\n([\s\S]*?)\n```[ \t]*$/gm;

/** 답 속의 보낼 글(```초안 … ```)을 떼어 둔다. 글에는 울타리만 빠지고 내용은 남는다. */
export function splitDrafts(text: string): { text: string; drafts: string[] } {
  const drafts: string[] = [];
  const plain = text.replace(FENCE, (_, body: string) => {
    if (body.trim()) drafts.push(body.trim());
    return body;
  });
  return { text: plain, drafts };
}
