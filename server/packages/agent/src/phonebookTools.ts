// 번호 연락처를 쓰는 도구(명세 15 §6.3). 번호 전체는 모델에 주지 않는다.
import { tool, type ToolSet } from 'ai';
import { obj } from './tools.js';

export const FIND_PHONEBOOK = 'find_phonebook';
export const SHOW_PHONE_NUMBER = 'show_phone_number';
export const SET_PHONEBOOK_ALIAS = 'set_phonebook_alias';

/** `alias` 는 사용자의 말(`quote`)이 근거라 채팅 차례에만 준다. */
export function phonebookToolSet(o: { alias?: boolean } = {}): ToolSet {
  return {
    [FIND_PHONEBOOK]: tool({
      description: '사용자의 번호 연락처에서 사람을 이름·별명으로 찾는다. 이름, 식별자, 번호의 순번·종류·끝 네 자리를 준다. 호칭과 조사는 서버가 뗀다. 번호 전체는 주지 않는다.',
      inputSchema: obj({ name: { type: 'string', description: '찾을 이름이나 별명. 사용자가 부른 그대로(「민수」「박과장」「김씨」「엄마」).' } }, ['name']),
    }),
    [SHOW_PHONE_NUMBER]: tool({
      description: '번호를 알려 달라는 말에 번호 카드를 올린다. 같은 이름이 여럿이면 모두 넣는다. 번호는 카드에서 사용자만 본다.',
      inputSchema: obj({ ids: { type: 'array', items: { type: 'string' }, description: 'find_phonebook 이 준 식별자.' } }, ['ids']),
    }),
    ...(o.alias
      ? {
          [SET_PHONEBOOK_ALIAS]: tool({
            description: '저장된 이름과 다른 호칭(「엄마」)이 누구인지 사용자가 답하면 그 연락처의 별명으로 둔다. 기억에 저장하지 않는다.',
            inputSchema: obj(
              {
                id: { type: 'string', description: 'find_phonebook 이 준 식별자.' },
                alias: { type: 'string', description: '부르는 말.' },
                quote: { type: 'string', description: '누구인지 답한 사용자의 말에서 그대로 옮긴 한 조각.' },
              },
              ['id', 'alias', 'quote'],
            ),
          }),
        }
      : {}),
  };
}
