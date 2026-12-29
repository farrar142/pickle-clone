import { PC_NOT_DONE_TEXT, PC_STOPPED_TEXT } from '@pickle/protocol';

/** 무엇이 됐는지 말해 주지 않는 단계 줄. */
const VAGUE_ACTIONS = new Set(['페이지의 버튼을 눌렀어요', '입력칸에 입력했어요']);

export type PcStop = 'stopped' | 'unknown' | 'ran' | 'none';
const PC_STOP_TEXT: Record<PcStop, string> = {
  stopped: 'PC 에서 돌던 명령도 멈췄어요. 이미 한 일은 되돌리지 않아요.',
  unknown: 'PC 에 보낸 명령이 어디까지 됐는지는 확인하지 못했어요. 이미 한 일은 되돌리지 않아요.',
  ran: 'PC 에서 이미 한 일은 되돌리지 않아요.',
  none: 'PC 에서 실행한 것은 없어요.',
};

/** 답 문장의 주어. 말줄임표로 잘린 제목은 넣지 않는다. */
const taskSubject = (title: string): string => (title.endsWith('…') ? '그 일은' : `「${title}」 일은`);

/** 채팅 말이나 앱에서 그만둔 작업의 안내. 누르거나 입력한 것이 있으면 단계 줄을 그대로 적는다(둘째 조각 명세 §4). */
export const stoppedText = (title: string, all: readonly string[], unsure = false, unsent = false, pc?: PcStop): string => {
  const actions = all.filter((a) => !VAGUE_ACTIONS.has(a));
  if (pc) return `${taskSubject(title)} ${pc === 'none' && actions.length === 0 ? PC_NOT_DONE_TEXT : PC_STOPPED_TEXT}. ${PC_STOP_TEXT[pc]}${actions.length ? `\n그 전에 이미 한 것은 이래요.\n${actions.map((a) => `- ${a}`).join('\n')}` : ''}`;
  // 승인 전에 그만뒀으면 주문됐을 수도 있게 읽히지 않게 분명히 말한다.
  if (unsent && !unsure) return `${taskSubject(title)} 그만뒀어요. 주문하지 않았어요.${actions.length ? `\n그 전에 이미 한 것은 이래요.\n${actions.map((a) => `- ${a}`).join('\n')}` : ''}`;
  if (!unsure && all.length > 0 && actions.length === 0) return `${taskSubject(title)} 여기서 멈췄어요. 주문이 들어간 것은 확인되지 않았어요.`;
  return unsure
    ? `${taskSubject(title)} 여기서 멈췄어요. 마지막으로 누르거나 입력한 것이 됐는지는 확인하지 못했어요.${actions.length ? `\n그 전에 이미 한 것은 이래요.\n${actions.map((a) => `- ${a}`).join('\n')}` : ''}`
    : actions.length === 0
    ? `${taskSubject(title)} 그만뒀어요. 사이트에서 누르거나 입력한 것은 없어요.`
    : `${taskSubject(title)} 여기서 멈췄어요. 그 전에 이미 한 것은 이래요.\n${actions.map((a) => `- ${a}`).join('\n')}`;
};
