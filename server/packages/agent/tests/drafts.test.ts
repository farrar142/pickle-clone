import { describe, expect, it } from 'vitest';
import { splitDrafts } from '../src/drafts.js';

describe('splitDrafts', () => {
  it('울타리를 지우고 안의 글을 초안으로 모은다', () => {
    expect(splitDrafts('이렇게 보내 보세요.\n```초안\n내일 봬요.\n```\n고칠까요?')).toEqual({ text: '이렇게 보내 보세요.\n내일 봬요.\n고칠까요?', drafts: ['내일 봬요.'] });
  });
  it('다른 코드 블록은 그대로 둔다', () => {
    const text = '```js\n1\n```';
    expect(splitDrafts(text)).toEqual({ text, drafts: [] });
  });
});
