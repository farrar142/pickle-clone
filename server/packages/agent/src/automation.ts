import { tool, type ToolSet } from 'ai';
import { checkEveryText, QUIET_FROM_HOUR, QUIET_TO_HOUR } from '@pickle/protocol';
import { obj } from './tools.js';

export const CREATE_AUTOMATION = 'create_automation';
export const UPDATE_AUTOMATION = 'update_automation';
export const DELETE_AUTOMATION = 'delete_automation';

const DAY_NAMES = ['월', '화', '수', '목', '금', '토', '일'] as const;
const words = (description: string) => ({ type: 'array', items: { type: 'string' }, description });

/** 지금 만들 수 있는 신호 종류. 확인하는 쪽이 없는 종류는 주지 않는다. */
export type AutomationKind = 'cycle' | 'mail' | 'calendar' | 'web';

const quotes = {
  type: 'array',
  items: { type: 'string' },
  description: '할 일과 조건. 최근 사용자 말에서 그대로 옮긴 조각 1~3개(조각마다 4자 이상, 합쳐 200자 이하). 새로 쓰지 않는다. 할 수 없는 일을 말한 부분은 넣지 않는다',
};
const title = { type: 'string', description: '목록에 보일 짧은 이름(20자 이내, 사용자의 낱말로: 「회의 자료 챙기기」). 때·간격과 말에 없는 조건, 날짜·시각·「오늘」「내일」은 넣지 않는다. 사용자의 말과 같은 언어로 쓴다' };
const quote = { type: 'string', description: '사용자의 가장 최근 말에서 그대로 옮긴 부분' };
const id = { type: 'string', description: '시스템 프롬프트의 「[자동화 id]」' };
const period = { type: 'string', description: '끝나는 때를 말한 부분을 사용자의 말에서 그대로 옮긴다(「2시간 동안」「오늘까지」「금요일까지」). 말하지 않았으면 넣지 않는다. 시각을 셈하지 않는다' };

const TRIGGER_FIELDS: Record<AutomationKind, Record<string, unknown>> = {
  cycle: {
    every: { type: 'string', enum: ['weekdays', 'hours'], description: 'cycle: 평일(월~금)마다, 또는 몇 시간마다' },
    time: { type: 'string', description: 'cycle weekdays: HH:MM (24시간). 사용자가 말하지 않았으면 만들지 말고 묻는다' },
    hours: { type: 'integer', description: 'cycle hours: 2~12' },
    exceptDays: { type: 'array', items: { type: 'string', enum: [...DAY_NAMES] }, description: 'cycle hours: 돌지 않는 요일. 「주말 빼고」·「평일에만」이면 ["토","일"]. 말하지 않았으면 넣지 않는다' },
  },
  mail: {
    from: { type: 'array', items: { type: 'string' }, description: 'mail: 보낸이·제목에서 찾을 낱말(quotes 안의 글, 2자 이상)' },
    about: { type: 'string', description: 'mail·web: 뜻 조건(quotes 안의 글)' },
  },
  calendar: {
    when: { type: 'string', enum: ['before', 'changed'], description: 'calendar: 일정 전, 또는 새로 잡히거나 바뀌면' },
    minutes: { type: 'integer', description: 'calendar before: 몇 분 전(5~10080)' },
    words: { type: 'array', items: { type: 'string' }, description: 'calendar: 일정 제목에서 찾을 낱말(quotes 안의 글). 모든 일정이면 빈 배열' },
    except: { type: 'array', items: { type: 'string' }, description: 'calendar: 제목에 있으면 빼는 낱말(「회식은 빼고」의 회식). words 에 넣지 않는다' },
  },
  web: {
    url: { type: 'string', description: 'web: 사용자가 직접 적은 https 주소 전체. 없으면 만들지 말고 묻는다' },
    watch: { type: 'string', enum: ['price', 'stock', 'text', 'items'], description: 'web: 값·재고·글·새 글' },
    below: { type: 'number', description: 'web price: 이 값 아래로 내려가면(「밑이면·이하·미만」). 금액 기준을 watch=text 로 바꿔 만들지 않는다' },
    above: { type: 'number', description: 'web price: 이 값 위로 올라가면(「넘으면·이상·초과」). below 와 함께 넣지 않는다. 둘 다 말했으면 따로 두 번 부른다' },
    dropOnly: { type: 'boolean', description: 'web price: 금액 없이 「내려가면」이라고 했을 때만 true. 「바뀌면」이면(오를 때도 알림) 넣지 않는다' },
    seats: { type: 'boolean', description: 'web stock: 매진 좌석·취소표를 지켜봐 달라고 할 때만 true. 짧은 간격으로 보고 나면 끝난다. 예매까지 부탁했으면 action=task' },
    about: { type: 'string', description: 'mail·web: 뜻 조건(quotes 안의 글)' },
  },
};

export function automationToolSet(o: { kinds: readonly AutomationKind[]; existing: boolean }): ToolSet {
  const actions = ['notify', 'task', ...(o.kinds.includes('mail') ? ['event_card'] : [])];
  return {
    [CREATE_AUTOMATION]: tool({
      description: '새 메일·일정·웹 페이지가 바뀌거나, 평일마다·몇 시간마다 일을 시작해 달라는 부탁을 만든다. 매일·매주·매달·한 번은 create_schedule 이다. 지금 하지 않는다.',
      inputSchema: obj(
        {
          quotes,
          title,
          trigger: { type: 'object', properties: { type: { type: 'string', enum: [...o.kinds] }, ...Object.assign({}, ...o.kinds.map((k) => TRIGGER_FIELDS[k])) }, required: ['type'] },
          action: { type: 'string', enum: actions, description: `알리기만 하면 notify, 무언가 해 달라면 task(메일이 시작한 task 는 메일 내용을 받지 않아 답장 초안·요약은 못 한다)${o.kinds.includes('mail') ? ', 메일을 일정에 넣어 달라면 event_card' : ''}` },
          options: {
            type: 'object',
            properties: {
              repeat: { type: 'string', enum: ['once', 'every'], description: '한 번 알리고 끝이면 once' },
              ringAtNight: { type: 'boolean', description: '사용자가 밤에도 알려 달라고 말했을 때만' },
              period,
            },
          },
        },
        ['quotes', 'trigger', 'action'],
      ),
    }),
    ...(o.existing
      ? {
          [UPDATE_AUTOMATION]: tool({
            description: '사용자가 말한 대로 있는 자동화를 멈추거나, 다시 켜거나, 정한 때에 켜고 끄게 하거나, 할 일·시각·간격·요일·보낸이·낱말·분·기준 값·밤 알림·한 번/매번·끝나는 때를 고친다. 고치는 것만 넣는다. 지우고 새로 만들지 않는다.',
            inputSchema: obj(
              {
                id,
                quote,
                state: { type: 'string', enum: ['on', 'paused'], description: '지금 멈추면 paused, 지금 켜면 on. 때를 정해 켜거나 끄는 것은 resumeAt·pauseAt' },
                resumeAt: { type: 'string', description: '정한 때에 다시 켜기: 때를 말한 부분을 그대로 옮긴다(「내일 아침 9시에」「월요일부터」「3일 동안」). 「3일 동안 꺼 둬」는 state=paused 와 함께 넣는다. 시각을 셈하지 않는다' },
                pauseAt: { type: 'string', description: '정한 때에 멈추기(나중에 다시 켤 수 있다): 「6시에 꺼」의 「6시에」. 「6시까지만 해」처럼 그때 끝내는 것은 period' },
                quotes,
                time: { type: 'string', description: '평일 주기의 새 시각 HH:MM' },
                hours: { type: 'integer', description: '몇 시간마다의 새 간격(2~12)' },
                below: { type: 'number', description: '값 지켜보기의 새 아래 기준(「밑이면」)' },
                above: { type: 'number', description: '값 지켜보기의 새 위 기준(「넘으면」)' },
                from: words('mail: 고친 뒤의 보낸이·제목 낱말 전체(남길 것과 새로 말한 것). 모든 메일이면 빈 배열'),
                words: words('calendar: 고친 뒤의 제목 낱말 전체. 모든 일정이면 빈 배열'),
                except: words('calendar: 고친 뒤의 빼는 낱말 전체'),
                minutes: { type: 'integer', description: 'calendar before: 새 「몇 분 전」(5~10080)' },
                exceptDays: { type: 'array', items: { type: 'string', enum: [...DAY_NAMES] }, description: '몇 시간마다: 고친 뒤의 돌지 않는 요일 전체. 「주말에도」면 빈 배열' },
                ringAtNight: { type: 'boolean', description: '「밤에도 알려」면 true, 「밤에는 울리지 마」면 false' },
                repeat: { type: 'string', enum: ['once', 'every'], description: '「한 번만」이면 once, 「올 때마다·매번」이면 every' },
                period,
                noEnd: { type: 'boolean', description: '끝나는 때를 없애 달라고 했을 때만 true' },
              },
              ['id', 'quote'],
            ),
          }),
          [DELETE_AUTOMATION]: tool({ description: '사용자가 지워 달라고(그만해 달라고) 한 자동화를 지운다.', inputSchema: obj({ id, quote }, ['id', 'quote']) }),
        }
      : {}),
  };
}

export const AUTOMATION_GUIDE =
  '- 새 메일·일정·페이지가 바뀌면, 평일마다, 몇 시간마다 해 달라는 부탁은 create_automation 입니다. 주소나 시각이 필요한데 말에 없으면 지어내지 말고 묻습니다. 만들고 고치고 지웠다고 말하기 전에 도구를 부릅니다. 메일·일정 연결이 없어도 자동화 부탁이면 request_connection 말고 create_automation 을 부릅니다(연결 카드는 서버가 띄우고, 연결하면 만듭니다). 「2시간 동안」「금요일까지」처럼 끝나는 때를 말했으면 options.period 에 그 말을 옮깁니다.\n' +
  '- 있는 자동화의 보낸이·낱말·분·밤 알림·한 번/매번 같은 것을 바꾸자는 말은 update_automation 입니다. 「6시에 꺼」「내일 다시 켜」처럼 때를 정한 것은 pauseAt·resumeAt, 「6시까지만」처럼 그때 끝내는 것은 period 입니다. 날마다 되풀이해서 켜고 끄는 것은 못 합니다.\n' +
  '- 결제·은행·병원 메일은 사용자가 그 메일을 알려 달라고 할 때만 알리고, 보낸이와 제목으로만 가립니다(주제는 서버가 말에서 정합니다). 금액·본문 조건은 못 걸고, 작업이나 일정 카드에는 쓰지 않고 알림만 됩니다. 인증번호·비밀번호·로그인 메일은 어떤 부탁에서도 알리지 않습니다.\n' +
  '- 메일이 시작한 작업은 메일 내용을 받지 않습니다. 온 메일의 「답장 초안」「요약」은 못 한다고 말하고, 그 부분은 quotes 에서 빼고 알림(notify)만 켭니다.\n' +
  `- 조용한 시간(기본 ${QUIET_FROM_HOUR}시~${QUIET_TO_HOUR}시)에는 원래 폰이 울리지 않고 끝나는 때에 모아 한 번 알립니다. 시각을 정한 알림(평일 몇 시, 약속 몇 분 전)과 ringAtNight 는 밤에도 울립니다. 조용한 시간은 설정의 알림에서 끄거나 바꿉니다.\n` +
  `- 확인 간격은 정해져 있습니다: 메일 ${checkEveryText('mail')}, 일정 ${checkEveryText('calendar')}, 웹 ${checkEveryText('web')}. 말한 간격이 다르면 서버가 말풍선에 적습니다. 이것은 새 메일 알림의 간격입니다. 페이지(web) 지켜보기에는 빼는 요일도 없습니다. 「주말 빼고」나 다른 간격을 함께 말해도 되묻지 말고 web 지켜보기를 만든 뒤, 주말에도 확인하고 간격이 다르다는 것을 한 문장으로 말합니다. 「2시간마다 메일 확인해서 알려 줘」는 주기로 하는 일(trigger cycle, action task)이라 그 간격대로 됩니다. 다만 안 읽은 것만 고를 수는 없습니다.`;

export const SHOW_SCHEDULED = 'show_scheduled';

export const scheduledListToolSet = (): ToolSet => ({
  [SHOW_SCHEDULED]: tool({ description: '지금 켜 둔 예약·자동화가 무엇인지 물으면(「뭐 켜 놨지?」) 부른다. 서버가 목록을 말풍선으로 낸다.', inputSchema: obj({}, []) }),
});

export const SCHEDULED_LIST_GUIDE = `- 켜 둔 예약·자동화가 무엇인지, 몇 개인지 물으면 직접 적어 답하지 말고 ${SHOW_SCHEDULED} 를 부릅니다. 앞 대화에 적힌 목록은 옛것일 수 있습니다.`;
