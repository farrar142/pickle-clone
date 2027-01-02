// 가짜 모델의 이름·주소 연결(명세 23 §3, 25 §5).
import { describe, expect, it } from 'vitest';
import { reply, type LlmRequest } from '../../src/dev/devLlmRules.js';

const tools = ['add_mcp_server', 'find_mcp_server', 'request_service'].map((name) => ({ name }));

const answer = (words: string, before = '네.') =>
  reply(
    {
      system: '',
      tools,
      messages: [
        { role: 'user', content: '[지금] 2026년 12월 24일' },
        { role: 'assistant', content: before },
        { role: 'user', content: words },
      ],
    } satisfies LlmRequest,
    { shopUrl: 'http://shop.test', otherShopUrl: 'http://other.test' },
  )[0]!;

describe('가짜 모델 — MCP 연결의 말', () => {
  const ASKED_ADDRESS = '찾지 못했어요. 사이트 주소를 알려 주세요.';

  it('주소를 물은 뒤 전체 주소로 하는 연결 요청은 그 주소를 그대로 넘긴다', () => {
    for (const words of ['https://mcp.example.com/login/mcp 연결해 줘', 'https://mcp.example.com/login/mcp']) {
      expect(answer(words, ASKED_ADDRESS)).toEqual({ type: 'tool_use', name: 'add_mcp_server', input: { url: 'https://mcp.example.com/login/mcp' } });
    }
  });

  it('주소를 물은 뒤 호스트만 답하면 그 호스트를 넘긴다', () => {
    expect(answer('mcp.example.com이요', ASKED_ADDRESS)).toEqual({ type: 'tool_use', name: 'add_mcp_server', input: { url: 'mcp.example.com' } });
  });

  it('한글 이름의 서비스를 연결해 달라면 연결을 찾는다', () => {
    const words = '예시철도 연결해 줘';
    expect(answer(words)).toEqual({ type: 'tool_use', name: 'find_mcp_server', input: { name: '예시철도', quote: words } });
  });
});
