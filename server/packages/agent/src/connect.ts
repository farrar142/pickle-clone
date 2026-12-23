import { tool, type ToolSet } from 'ai';
import { obj } from './tools.js';

export const REQUEST_CONNECTION = 'request_connection';

/** 메일·일정이 필요한데 연결이 없을 때 대화 차례가 연결 카드를 띄우는 도구(명세 06 §4). */
export function connectionToolSet(providers: readonly ('google' | 'naver')[]): ToolSet {
  return {
    [REQUEST_CONNECTION]: tool({
      description: '사용자의 메일이나 일정이 있어야 할 수 있는 부탁인데 연결돼 있지 않을 때 연결 카드를 띄운다. 연결 방법을 말로 설명하지 않는다.',
      inputSchema: obj(
        {
          service: { type: 'string', enum: ['mail', 'calendar'] },
          provider: { type: 'string', enum: [...providers], description: '사용자가 네이버 메일을 말했으면 naver, 아니면 google. 일정은 google 에만 있다.' },
        },
        ['service'],
      ),
    }),
  };
}

export const LOOK_UP = 'look_up';

/** 메일·일정을 찾는 도구(명세 06 §4). 일하는 모델은 찾을 조건만 고르고 결과는 보지 않는다. */
export function lookUpToolSet(o: { addEvent?: boolean } = {}): ToolSet {
  return {
    [LOOK_UP]: tool({
      description:
        '사용자의 메일이나 캘린더에서 찾아 사용자에게 바로 답한다. 메일·일정을 묻는 말에는 짐작해 답하지 말고 부른다. 앞서 「메일·일정을 보고 답함」으로 남은 답에 이어 묻는 말도 다시 부른다. 찾은 내용은 너에게 돌아오지 않는다.',
      inputSchema: obj(
        {
          kind: { type: 'string', enum: ['mail', 'calendar'], description: '메일인가 일정인가.' },
          query: { type: 'string', description: '메일·일정에 실제로 들어 있을 낱말 한두 개. 기간만 묻는 말이면 뺀다.' },
          from: { type: 'string', description: '찾을 기간의 첫날 YYYY-MM-DD. 모르면 뺀다.' },
          to: { type: 'string', description: '찾을 기간의 마지막 날 YYYY-MM-DD(그날 포함). 모르면 뺀다.' },
          ...(o.addEvent ? { purpose: { type: 'string' as const, enum: ['add_event'], description: '메일에 적힌 일정을 캘린더에 넣어 달라는 말이면 add_event. 그 밖에는 뺀다.' } } : {}),
        },
        ['kind'],
      ),
    }),
  };
}

export const ADD_EVENT = 'add_event';

/** 캘린더에 넣을 일정을 확인 카드로 띄우는 도구(명세 06 §4). 넣는 것은 사용자의 단추다. */
export function addEventToolSet(): ToolSet {
  return {
    [ADD_EVENT]: tool({
      description: '사용자가 말한 일정을 캘린더에 넣을지 묻는 확인 카드를 띄운다. 메일에 적힌 일정은 이것 대신 look_up 의 purpose=add_event 를 쓴다.',
      inputSchema: obj(
        {
          quote: { type: 'string', description: '넣어 달라고 한 사용자의 말에서 그대로 옮긴 한 조각.' },
          title: { type: 'string', description: '일정 제목. 40자 이내.' },
          start: { type: 'string', description: '시작 YYYY-MM-DDTHH:mm. 종일이면 YYYY-MM-DD.' },
          end: { type: 'string', description: '끝(start 와 같은 꼴). 말하지 않았으면 뺀다.' },
          place: { type: 'string', description: '장소. 30자 이내. 말하지 않았으면 뺀다.' },
        },
        ['quote', 'title', 'start'],
      ),
    }),
  };
}
