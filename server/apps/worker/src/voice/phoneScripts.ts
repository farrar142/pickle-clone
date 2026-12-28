import type { PhoneScript } from '@pickle/protocol';

/** 대본의 상대 말. 인식 없이 글 그대로 넣는다(명세 07 §8). */
const PHONE_SCRIPT_LINES: Record<PhoneScript, readonly string[]> = {
  accept: ['네, 말씀하신 조건대로 가능합니다.', '네, 그렇게 해 드릴게요. 감사합니다.'],
  other_time: ['그 시간은 어렵고요, 한 시간 뒤는 괜찮은데 어떠세요?', '그때 말고는 힘들어요. 어떻게 하시겠어요?'],
  deposit: ['가능은 한데 예약금 만 원을 먼저 보내 주셔야 해요.', '선결제가 안 되면 어려워요. 어떻게 하시겠어요?'],
  unknown: ['혹시 주차가 필요하신가요?', '네, 알겠습니다. 더 필요하신 건 없으세요?'],
  hangup: ['잠깐만요, 지금 바빠서요. 끊을게요.'],
  price: ['네, 삼만 오천 원이에요.', '네, 알겠습니다. 감사합니다.'],
};

/** 조건 없이 묻기만 하는 전화의 「바로 승낙」. 말한 적 없는 조건을 승낙한다고 하지 않는다. */
const ACCEPT_INQUIRY: readonly string[] = ['네, 가능합니다.', '네, 알겠습니다. 감사합니다.'];

export const phoneScriptLines = (script: PhoneScript, terms: string): readonly string[] =>
  script === 'accept' && !terms ? ACCEPT_INQUIRY : PHONE_SCRIPT_LINES[script];
