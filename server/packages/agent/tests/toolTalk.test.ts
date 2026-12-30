import { describe, expect, it } from 'vitest';
import { toolTalkGate, withoutToolTalk } from '../src/toolTalk.js';

const LEAK = '[Tool result: remind_later returned {"ok":true,"id":"a1"}] The reminder has been set; I should not add more text.';

/** 글자 하나씩 흘려 낸 결과. */
const streamed = (text: string, said = ''): string => {
  let out = '';
  const gate = toolTalkGate(said, (c) => (out += c));
  for (const c of text) gate.push(c);
  gate.end();
  return out;
};

describe('도구 꼴의 글', () => {
  it.each([
    LEAK,
    '[Tool call: create_schedule]',
    '[tool_result]\n{"ok":true}',
    '[도구 결과: remind_later {"ok":true}]',
    '<tool_result>\n{"ok":true}\n</tool_result>',
    '<function_calls>\n<invoke name="remind_later">\n</invoke>\n</function_calls>',
  ])('지운다: %s', (text) => {
    expect(withoutToolTalk(text, '1분 뒤에 알려 줘').replace(/\{"ok":true\}/, '')).toBe('');
  });

  it('덜 닫힌 JSON 은 닫힐 때까지 지우고 앞뒤 말은 둔다', () => {
    const text = '예약했어요.\n[Tool result: remind_later returned {\n  "ok": true\n}]\n물 마시는 것 잊지 마세요.';
    expect(withoutToolTalk(text, '')).toBe('예약했어요.\n물 마시는 것 잊지 마세요.');
    expect(streamed(text)).toBe('예약했어요.\n물 마시는 것 잊지 마세요.');
  });

  it('흘려 낼 때도 지운다', () => {
    expect(streamed(LEAK)).toBe('');
    expect(streamed(`${LEAK}\n네.`)).toBe('네.');
  });

  it.each(['[공지] 내일은 쉽니다.', '[Tool use guide](https://example.com)', '1. 도구를 고르세요.\n<br>', '[Toolbox] 정리'])('그대로 둔다: %s', (text) => {
    expect(withoutToolTalk(text, '')).toBe(text);
    expect(streamed(text)).toBe(text);
  });

  it('사용자가 그런 글을 옮겨 달라고 하면 둔다', () => {
    expect(withoutToolTalk(LEAK, 'Tool result 형식 예를 그대로 적어 줘')).toBe(LEAK);
    expect(streamed(LEAK, '도구 결과 꼴을 보여 줘')).toBe(LEAK);
  });
});
