import { tool, type ToolSet } from 'ai';
import { obj } from './tools.js';

export const PHONE_CALL = 'phone_call';

/** 연습 전화를 거는 도구(명세 07 §8). 대화 차례와 통화 차례만 가진다. */
export function phoneCallToolSet(): ToolSet {
  return {
    [PHONE_CALL]: tool({
      description: '사용자 대신 연습 전화를 건다(실제 전화가 아니고 사용자가 앱에서 상대 역할로 받는다).',
      inputSchema: obj(
        {
          contact: { type: 'string', description: '전화할 상대의 이름(가게·사람). 전화번호는 넣지 않는다.' },
          purpose: { type: 'string', description: '용건 한 문장.' },
          terms: {
            type: 'object',
            description: '상대와 확정해도 되는 조건. 사용자가 말한 것만. 묻기만 하는 전화면 뺀다.',
            properties: {
              date: { type: 'string', description: 'YYYY-MM-DD' },
              time: { type: 'string', description: 'HH:MM' },
              people: { type: 'integer' },
              name: { type: 'string', description: '예약자 이름. 20자 이내.' },
            },
            additionalProperties: false,
          },
          disclose: { type: 'array', items: { type: 'string' }, description: '상대에게 알려 줘도 되는 것. 사용자가 말한 것만, 5개 이내.' },
          quote: { type: 'string', description: '전화해 달라고 한 사용자의 말에서 그대로 옮긴 한 조각.' },
        },
        ['contact', 'purpose', 'quote'],
      ),
    }),
  };
}
