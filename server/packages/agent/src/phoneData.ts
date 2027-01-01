import { tool, type ToolSet } from 'ai';
import { obj } from './tools.js';

export const PHONE_CLOCK_TOOL = 'phone_clock';
export const PHONE_PHOTOS_TOOL = 'phone_photos';

/** 휴대폰의 알람·타이머와 사진(명세 21 §16.31). 켠 것만 준다. */
export function phoneToolSet(o: { clock: boolean; photos: boolean }): ToolSet {
  return {
    ...(o.clock
      ? {
          [PHONE_CLOCK_TOOL]: tool({
            description: '사용자의 휴대폰에 알람을 맞추거나 끄고 타이머를 잰다. 사용자가 해 달라고 말했을 때만 부른다. 정해진 때에 피클이 말을 거는 것은 예약이고 이 도구가 아니다.',
            inputSchema: obj(
              {
                action: { type: 'string', enum: ['set_alarm', 'cancel_alarm', 'start_timer'], description: '알람 맞추기, 알람 끄기, 타이머.' },
                time: { type: 'string', description: '알람 시각 HH:MM(24시간). 끌 때 시각을 말하지 않았으면 뺀다.' },
                minutes: { type: 'number', description: '타이머의 분.' },
                seconds: { type: 'number', description: '타이머의 초.' },
                label: { type: 'string', description: '알람·타이머 이름. 말했을 때만.' },
              },
              ['action'],
            ),
          }),
        }
      : {}),
    ...(o.photos
      ? {
          [PHONE_PHOTOS_TOOL]: tool({
            description: '사용자의 휴대폰 사진. 먼저 list 로 목록(날짜·종류·파일 이름)을 보고, 일에 필요한 사진만 골라 bring 으로 채팅에 가져온 뒤 open_attachment 로 열어 본다. 사용자가 사진을 찾거나 보라고 말했을 때만 부른다.',
            inputSchema: obj(
              {
                action: { type: 'string', enum: ['list', 'bring'], description: '목록 보기 또는 가져오기.' },
                from: { type: 'string', description: '찍은 기간의 첫날 YYYY-MM-DD. 모르면 뺀다.' },
                to: { type: 'string', description: '찍은 기간의 마지막 날 YYYY-MM-DD(그날 포함). 모르면 뺀다.' },
                ids: { type: 'array', items: { type: 'string' }, description: 'bring 에서 가져올 사진의 id(list 의 결과).' },
              },
              ['action'],
            ),
          }),
        }
      : {}),
  };
}
