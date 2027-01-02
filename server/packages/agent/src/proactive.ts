// 대화의 「먼저 말하기」 끄기·켜기 도구(명세 22 §9).
import { tool, type ToolSet } from 'ai';
import { obj } from './tools.js';

export const SET_PROACTIVE = 'set_proactive';

/** 먼저 말하기의 갈래: 메일 제안, 일정 제안, 마감 알림, 다시 꺼내기, 답장 확인, 아침 브리핑. */
export const PROACTIVE_KINDS = ['mail', 'calendar', 'deadline', 'followup', 'reply_check', 'briefing'] as const;
export type ProactiveKind = (typeof PROACTIVE_KINDS)[number];

export const PROACTIVE_GUIDE = [
  '- 피클이 먼저 말하는 것을 그만하거나 다시 해 달라는 말은 set_proactive 로 받습니다. 「그만 제안해」·제안 바로 뒤의 「그만 물어봐」는 mail 과 calendar, 「마감 알림 하지 마」는 deadline, 「먼저 챙기지 마」는 followup, 「답장 확인하지 마」는 reply_check, 「브리핑 그만」은 briefing, 「아무것도 먼저 말하지 마」는 여섯 갈래 모두입니다.',
  '- 「그만 좀 해」처럼 가리키는 것이 없으면 도구를 부르지 말고 무엇을 그만할지 묻습니다. 예약 하나를 멈추거나 지워 달라는 말은 예약 도구입니다.',
  '- 「다시 말해도 돼」처럼 무엇인지 가리키지 않고 다시 해 달라는 말은 되묻지 말고 「지금 끈 것」의 갈래를 모두 kinds 에 넣어 on 을 true 로 부릅니다.',
  '- 특정 보낸이·낱말·광고만 말하지 말라는 말은 on 을 false 로 해 mute 로 받습니다. mute 의 값은 사용자의 말에 있는 글입니다. 사용자가 다시 말하기 전에는 켜지 않습니다.',
].join('\n');

export function proactiveToolSet(): ToolSet {
  return {
    [SET_PROACTIVE]: tool({
      description: '피클이 먼저 말하는 것(제안·마감 알림·다시 꺼내기·답장 확인·아침 브리핑)을 끄거나 다시 켠다. 사용자가 말했을 때만 부른다.',
      inputSchema: obj(
        {
          on: { type: 'boolean', description: '다시 켜면 true, 끄면 false. 말하지 말라는 대상(mute)을 새로 거는 것도 false' },
          kinds: { type: 'array', items: { type: 'string', enum: [...PROACTIVE_KINDS] }, description: '끄거나 켤 갈래. mute 만 바꾸면 비운다' },
          mute: {
            type: 'object',
            description: '특정 대상만: sender(보낸이 주소·이름), word(메일·일정 제목의 낱말), ad(광고)',
            properties: { type: { type: 'string', enum: ['sender', 'word', 'ad'] }, value: { type: 'string', description: '사용자의 말에서 그대로 옮긴 글. ad 는 비운다' } },
            required: ['type'],
          },
          quote: { type: 'string', description: '사용자의 가장 최근 말에서 그대로 옮긴 부분' },
        },
        ['on', 'quote'],
      ),
    }),
  };
}
