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
