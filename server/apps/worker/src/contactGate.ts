// 전화·문자를 하겠다는 부탁은 작업이 되지 않는다(명세 07 §8). 작업은 전화를 걸 수도 문자를 보낼 수도 없다.
import { ASK_PERMISSION, asksToCall, cardContacts, type AgentCall } from '@pickle/agent';

const REFUSALS = {
  phone: { text: '작업을 만들지 않았다. 전화해 달라는 부탁은 phone_call 을 부른다(웹 도구·ask_permission 아님). 상대나 용건이 분명하지 않으면 사용자에게 묻는다.', fallback: '전화를 준비하지 못했어요. 누구에게 어떤 용건인지 다시 말해 주세요.' },
  call: { text: '작업을 만들지 않았다. 전화는 걸 수 없다. 카드나 작업 없이, 전화는 걸 수 없다고 바로 말한다.', fallback: '전화는 걸 수 없어요.' },
  sms: { text: '작업을 만들지 않았다. 문자는 보낼 수 없다. 카드나 작업 없이, 문자는 보낼 수 없다고 바로 말한다.', fallback: '문자는 보낼 수 없어요.' },
};

/** 작업이 되려던 호출 [calls] 를 돌려보낼 때의 결과. 넘겨도 되면 빈 배열. [phone] 은 이 차례에 phone_call 이 있는지. */
export function contactRefusals(calls: readonly AgentCall[], said: string, phone: boolean) {
  if (calls.length === 0) return [];
  const kind = asksToCall(said) ? 'call' : calls.flatMap((c) => (c.name === ASK_PERMISSION ? (cardContacts(c.input) ?? []) : []))[0];
  if (!kind) return [];
  const refusal = REFUSALS[kind === 'call' && phone ? 'phone' : kind];
  return calls.map((call) => ({ call, ok: false, ...refusal }));
}

/** 「전화 걸라고 알려 줘」처럼 그때 알려 달라는 말. */
const REMIND_ONLY = /(?:라고|야\s*(?:한)?다고)\s*(?:꼭\s*|좀\s*)?(?:알려|알림|깨워|리마인드)/;

/** 때가 돼서 돌 일 [instruction] 의 목적이 전화인지(명세 07 §8). 전화는 정한 때에 걸 수 없고 작업으로도 하지 않는다. */
export const callsLater = (instruction: string): boolean => asksToCall(instruction) && !REMIND_ONLY.test(instruction);

/** 예약·자동화로 만들려던 전화 부탁을 돌려보낼 때의 글. */
export const LATER_CALL_REFUSAL = {
  text: '만들지 않았다. 정한 때에 전화를 걸 수는 없다. 그렇게 말하고, 지금은 걸지 않는다. phone_call 이 있으면 지금 걸지 묻고, 때에 맞춰 알려 주기만 원하면 remind_later 를 쓴다.',
  fallback: '정한 때에 전화를 걸 수는 없어요. 그때 전화하라고 알려 드릴 수는 있어요.',
};

export const laterCallText = (title: string): string => `정한 때의 전화는 걸 수 없어요: 「${title}」`;
