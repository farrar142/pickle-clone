import { MAIL_ACTIONS } from '@pickle/protocol';
import { tool, type ToolSet } from 'ai';
import { obj } from './tools.js';

export const REQUEST_CONNECTION = 'request_connection';

/** 메일·일정이 필요한데 연결이 없을 때 대화 차례가 연결 카드를 띄우는 도구(명세 06 §4). */
export function connectionToolSet(providers: readonly ('google' | 'microsoft' | 'naver' | 'device')[], o: { phonebook?: boolean } = {}): ToolSet {
  return {
    [REQUEST_CONNECTION]: tool({
      description: '사용자의 메일·일정·번호 연락처가 있어야 할 수 있는 부탁인데 연결돼 있지 않을 때 연결 카드를 띄운다. 연결 방법을 말로 설명하지 않는다.',
      inputSchema: obj(
        {
          service: { type: 'string', enum: ['mail', 'calendar', ...(o.phonebook ? ['phonebook' as const] : [])] },
          provider: { type: 'string', enum: [...providers], description: '사용자가 네이버 메일을 말했으면 naver, Outlook·마이크로소프트를 말했으면 microsoft. 일정에서 「폰 캘린더」「휴대폰 일정」이라 하면 device, 「구글」이라 하면 google, 어느 것인지 말하지 않았으면 뺀다.' },
        },
        ['service'],
      ),
    }),
  };
}

export const LOOK_UP = 'look_up';

/** 메일·일정을 찾는 도구(명세 06 §4). 일하는 모델은 찾을 조건만 고르고 결과는 보지 않는다. */
export function lookUpToolSet(o: { addEvent?: boolean; mail?: boolean; calendar?: boolean; phone?: readonly string[]; finance?: readonly string[] } = {}): ToolSet {
  const phone = o.phone ?? [];
  const finance = o.finance ?? [];
  const kinds = [...(o.mail === false ? [] : ['mail']), ...(o.calendar === false ? [] : ['calendar']), ...phone, ...finance];
  return {
    [LOOK_UP]: tool({
      description:
        (phone.length ? `휴대폰의 ${phone.join('·')}(reminders 미리 알림, music 음악 보관함과 최근 들은 것, steps 걸음 수, screen_time 스크린 타임)도 여기서 찾는다. ` : '') +
        (finance.length ? '연결한 금융 계좌(balances 잔액, transactions 거래, recurring 반복 결제)도 여기서 찾는다. 읽기만 하고 이체·결제는 하지 않는다. ' : '') +
        '사용자의 메일이나 캘린더에서 찾아 사용자에게 바로 답한다. 메일·일정을 묻는 말에는 짐작해 답하지 말고 부른다. 앞서 「메일·일정을 보고 답함」으로 남은 답에 이어 묻는 말도 다시 부른다. 찾은 내용은 너에게 돌아오지 않는다.',
      inputSchema: obj(
        {
          kind: { type: 'string', enum: kinds, description: '어디에서 찾는가.' },
          query: { type: 'string', description: '메일·일정에 실제로 들어 있을 낱말 한두 개. 기간만 묻는 말이면 뺀다. 네이버 메일은 보낸이·제목에서만 찾는다(본문 낱말로는 찾지 못한다). 본문 내용으로 묻는 말이면 보낸이·제목의 낱말과 기간으로 좁힌다.' },
          from: { type: 'string', description: '찾을 기간의 첫날 YYYY-MM-DD. 모르면 뺀다.' },
          to: { type: 'string', description: '찾을 기간의 마지막 날 YYYY-MM-DD(그날 포함). 모르면 뺀다.' },
          ...(o.addEvent ? { purpose: { type: 'string' as const, enum: ['add_event'], description: '메일에 적힌 일정을 캘린더에 넣어 달라는 말이면 add_event. 그 밖에는 뺀다.' } } : {}),
        },
        ['kind'],
      ),
    }),
  };
}

export const CHANGE_MAIL = 'change_mail';

/** 메일 보관·라벨·휴지통(명세 21 §7). 대상은 서버가 찾고, 바로 할지 카드로 물을지도 서버가 정한다. */
export function changeMailToolSet(): ToolSet {
  return {
    [CHANGE_MAIL]: tool({
      description: '메일을 보관·받은 편지함으로·읽음·별표·중요 표시·라벨·휴지통으로 바꾼다. 어느 메일인지는 서버가 찾는다. 설정에 따라 바로 하거나 확인 카드를 띄우며 결과가 어느 쪽인지 말해 준다. 메일 보내기는 이 도구가 아니다.',
      inputSchema: obj(
        {
          action: { type: 'string', enum: [...MAIL_ACTIONS], description: 'archive 보관, unarchive 받은 편지함으로, label_add·label_remove 라벨 붙이기·떼기, label_create 라벨 만들기, read·unread, star·unstar 별표, important·unimportant, trash 휴지통으로, untrash 휴지통에서 꺼내기.' },
          label: { type: 'string', description: '라벨 이름. 라벨 동작에만.' },
          from: { type: 'string', description: '보낸이의 이름이나 주소. 사용자의 말에 있는 낱말만.' },
          subject: { type: 'string', description: '제목의 낱말. 사용자의 말에 있는 낱말만.' },
          after: { type: 'string', description: '이 날부터 온 것 YYYY-MM-DD. 사용자가 날짜를 말했을 때만.' },
          before: { type: 'string', description: '이 날까지 온 것 YYYY-MM-DD. 사용자가 날짜를 말했을 때만.' },
          account: { type: 'string', description: '사용자가 계정을 말했으면 그 주소나 낱말.' },
          quote: { type: 'string', description: '해 달라고 한 사용자의 말에서 그대로 옮긴 한 조각.' },
        },
        ['action', 'quote'],
      ),
    }),
  };
}

export const PROPOSE_MAIL = 'propose_mail';

export const ANSWER_SUGGESTION = 'answer_suggestion';

/** 먼저 말하기의 열린 제안에 말로 답한다(명세 22 §4). */
export function answerSuggestionToolSet(): ToolSet {
  return {
    [ANSWER_SUGGESTION]: tool({
      description: '열린 제안에 사용자가 말로 답했을 때 부른다. yes 면 답장 초안을 쓰거나 일을 맡고, no 면 그 제안을 닫고, later 면 그대로 둔다. 메일을 보내거나 확인 카드를 대신 누르지 않는다.',
      inputSchema: obj(
        {
          id: { type: 'string', description: '열린 제안의 id' },
          answer: { type: 'string', enum: ['yes', 'no', 'later'], description: '해 달라는 말이면 yes, 하지 말라는 말이면 no, 나중에 하겠다는 말이면 later' },
          quote: { type: 'string', description: '그렇게 답한 사용자의 말 그대로' },
        },
        ['id', 'answer', 'quote'],
      ),
    }),
  };
}

/** 메일 보내기·답장·전달(명세 21 §7). 늘 카드이고, 받는 사람은 서버가 확인한다. */
export function proposeMailToolSet(): ToolSet {
  const list = (description: string) => ({ type: 'array' as const, items: { type: 'string' as const }, description });
  return {
    [PROPOSE_MAIL]: tool({
      description:
        '메일을 새로 보내거나(new) 답장(reply)·전체 답장(reply_all)·전달(forward)하는 확인 카드를 띄운다. 사용자가 카드의 단추를 눌러야 보낸다. 답장·전달할 메일은 서버가 찾는다. 답장 초안을 메일함에 저장만 해 달라면 draft 를 준다.',
      inputSchema: obj(
        {
          kind: { type: 'string', enum: ['new', 'reply', 'reply_all', 'forward'] },
          from: { type: 'string', description: '답장·전달할 메일의 보낸이 이름이나 주소.' },
          match: { type: 'string', description: '답장·전달할 메일의 제목 낱말.' },
          after: { type: 'string', description: '그 메일이 온 날의 첫날 YYYY-MM-DD.' },
          before: { type: 'string', description: '그 메일이 온 날의 마지막 날 YYYY-MM-DD.' },
          to: list('받는 사람. 사용자가 직접 친 주소이거나 사용자가 말한 이름 그대로. 답장이면 뺀다. 주소를 지어 내지 않는다.'),
          cc: list('참조. to 와 같은 규칙.'),
          bcc: list('숨은 참조. to 와 같은 규칙.'),
          subject: { type: 'string', description: '새 메일의 제목. 답장·전달은 빼면 원래 제목에 붙인다.' },
          body: { type: 'string', description: '보낼 본문 전체. 사용자가 시킨 언어로, 없으면 원래 메일의 언어로. draftFromOriginal 이나 revisesCardId 를 주면 본문 대신 사용자가 시킨 내용을 적는다.' },
          draftFromOriginal: { type: 'boolean', description: '원래 메일의 내용을 보고 써야 하면 true. 너는 그 내용을 보지 못한다.' },
          attachmentIds: list('붙일 파일. 대화의 [첨부] 줄에 있는 id 이거나 보관함 파일 이름. 전달은 원래 메일의 첨부가 저절로 붙는다.'),
          expectReplyBy: { type: 'string', description: '보낸 뒤 상대의 답이 필요해 보이면(묻거나 부탁하는 메일) 준다. 답을 확인할 날짜 YYYY-MM-DD, 말한 날짜가 없으면 빈 문자열(보낸 다음 날). 답이 필요 없으면 빼 둔다.' },
          revisesCardId: { type: 'string', description: '열려 있는 메일 카드를 고칠 때 그 카드의 id. 바꾸는 칸만 준다. 참조·숨은 참조·첨부를 빼려면 그 칸을 빈 배열로 준다.' },
          draft: { type: 'boolean', description: '보내지 않고 메일함의 임시보관에 저장한다.' },
          account: { type: 'string', description: '사용자가 계정을 말했으면 그 주소나 낱말.' },
          quote: { type: 'string', description: '해 달라고 한 사용자의 말에서 그대로 옮긴 한 조각.' },
        },
        ['kind', 'quote'],
      ),
    }),
  };
}

export const MAIL_FILE = 'mail_file';

/** 메일에 붙은 파일 읽기·가져오기(명세 21 §7). 파일의 글은 읽는 모델만 본다. */
export function mailFileToolSet(): ToolSet {
  return {
    [MAIL_FILE]: tool({
      description: '메일에 붙은 파일을 읽어 물음에 답하거나(read), 채팅과 보관함으로 가져온다(save). 어느 메일인지는 서버가 찾고, 맞는 것이 여럿이면 가장 새 메일을 쓴다. 내용과 답은 너에게 주지 않고 사용자에게 바로 보낸다.',
      inputSchema: obj(
        {
          action: { type: 'string', enum: ['read', 'save'], description: 'read 는 읽어서 답하기, save 는 파일 가져오기.' },
          from: { type: 'string', description: '보낸이의 이름이나 주소.' },
          subject: { type: 'string', description: '제목의 낱말.' },
          after: { type: 'string', description: '이 날부터 온 것 YYYY-MM-DD.' },
          before: { type: 'string', description: '이 날까지 온 것 YYYY-MM-DD.' },
          name: { type: 'string', description: '파일 이름의 낱말.' },
          account: { type: 'string', description: '사용자가 계정을 말했으면 그 주소나 낱말.' },
          question: { type: 'string', description: 'read 일 때 파일에 대해 알고 싶은 것.' },
        },
        ['action'],
      ),
    }),
  };
}

export const ADD_EVENT = 'add_event';

const ATTENDEES = {
  type: 'array' as const,
  items: { type: 'string' as const },
  description: '초대할 사람. 사용자가 직접 친 메일 주소나, 사용자가 말한 이름 그대로. 주소를 짓거나 메일 글에서 옮기지 않는다. 초대가 없으면 뺀다.',
};

/** 캘린더에 일정을 넣는 도구(명세 06 §4, 21 §7). 바로 할지 카드로 물을지는 서버가 정한다. */
export function addEventToolSet(): ToolSet {
  return {
    [ADD_EVENT]: tool({
      description: '사용자가 말한 일정을 캘린더에 넣는다. 설정에 따라 바로 넣거나 확인 카드를 띄우며 결과가 어느 쪽인지 말해 준다. 메일에 적힌 일정은 이것 대신 look_up 의 purpose=add_event 를 쓴다.',
      inputSchema: obj(
        {
          quote: { type: 'string', description: '넣어 달라고 한 사용자의 말에서 그대로 옮긴 한 조각.' },
          title: { type: 'string', description: '일정 제목. 40자 이내.' },
          start: { type: 'string', description: '시작 YYYY-MM-DDTHH:mm. 종일이면 YYYY-MM-DD.' },
          end: { type: 'string', description: '끝(start 와 같은 꼴). 말하지 않았으면 뺀다.' },
          place: { type: 'string', description: '장소. 30자 이내. 말하지 않았으면 뺀다.' },
          calendar: { type: 'string', description: '사용자가 「휴대폰에」라고 했으면 휴대폰, 캘린더 이름을 말했으면 그 이름. 말하지 않았으면 뺀다.' },
          memo: { type: 'string', description: '사용자가 메모로 남기라고 한 말. 말하지 않았으면 뺀다.' },
          repeat: { type: 'string', description: '반복 일정이면 RRULE. 예: FREQ=WEEKLY;BYDAY=TU, FREQ=MONTHLY;BYMONTHDAY=1;COUNT=6. start 는 첫 회차다. 반복이 아니면 뺀다.' },
          attendees: ATTENDEES,
        },
        ['quote', 'title', 'start'],
      ),
    }),
  };
}

export const CHANGE_EVENT = 'change_event';
export const DELETE_EVENT = 'delete_event';

const FIND_EVENT = {
  quote: { type: 'string' as const, description: '고치거나 지워 달라고 한 사용자의 말에서 그대로 옮긴 한 조각.' },
  query: { type: 'string' as const, description: '지금 일정 제목에 실제로 들어 있을 낱말 한두 개. 날짜만 말했으면 뺀다.' },
  date: { type: 'string' as const, description: '지금 일정이 있는 날 YYYY-MM-DD. 모르면 뺀다.' },
};

const SCOPE = {
  type: 'string' as const,
  enum: ['this', 'all'],
  description: '반복 일정에서 「이번만」이면 this, 「전체」면 all. 사용자가 말하지 않았으면 뺀다.',
};

/** 연결한 캘린더와 휴대폰 캘린더의 일정을 고치고 지운다(명세 15 §7, 21 §7). 일정은 서버가 찾는다. */
export function editEventToolSet(): ToolSet {
  return {
    [CHANGE_EVENT]: tool({
      description: '캘린더의 일정을 고친다. 새 값만 적는다. 설정에 따라 바로 고치거나 확인 카드를 띄우며 결과가 어느 쪽인지 말해 준다.',
      inputSchema: obj(
        {
          ...FIND_EVENT,
          start: { type: 'string', description: '새 시작 YYYY-MM-DDTHH:mm. 종일이면 YYYY-MM-DD. 바꾸지 않으면 뺀다.' },
          end: { type: 'string', description: '새 끝(start 와 같은 꼴). 말하지 않았으면 뺀다.' },
          title: { type: 'string', description: '새 제목. 바꾸지 않으면 뺀다.' },
          place: { type: 'string', description: '새 장소. 바꾸지 않으면 뺀다.' },
          scope: SCOPE,
          attendees: ATTENDEES,
        },
        ['quote'],
      ),
    }),
    [DELETE_EVENT]: tool({
      description: '캘린더의 일정을 지운다. 설정에 따라 바로 지우거나 확인 카드를 띄우며 결과가 어느 쪽인지 말해 준다.',
      inputSchema: obj({ ...FIND_EVENT, scope: SCOPE }, ['quote']),
    }),
  };
}

export const RESPOND_INVITE = 'respond_invite';

export function respondInviteToolSet(): ToolSet {
  return {
    [RESPOND_INVITE]: tool({
      description: '받은 일정 초대에 수락·거절·미정으로 답한다. 설정에 따라 바로 답하거나 확인 카드를 띄운다.',
      inputSchema: obj(
        {
          quote: { type: 'string', description: '답해 달라고 한 사용자의 말에서 그대로 옮긴 한 조각.' },
          query: FIND_EVENT.query,
          date: FIND_EVENT.date,
          response: { type: 'string', enum: ['accept', 'decline', 'tentative'] },
        },
        ['quote', 'response'],
      ),
    }),
  };
}
