import { tool, type ToolSet } from 'ai';
import { obj } from './tools.js';

export const REQUEST_CONNECTION = 'request_connection';

/** 메일·일정이 필요한데 연결이 없을 때 대화 차례가 연결 카드를 띄우는 도구(명세 06 §4). */
export function connectionToolSet(): ToolSet {
  return {
    [REQUEST_CONNECTION]: tool({
      description: '사용자의 메일이나 일정이 있어야 할 수 있는 부탁인데 연결돼 있지 않을 때 연결 카드를 띄운다. 연결 방법을 말로 설명하지 않는다.',
      inputSchema: obj({ service: { type: 'string', enum: ['mail', 'calendar'] } }, ['service']),
    }),
  };
}
