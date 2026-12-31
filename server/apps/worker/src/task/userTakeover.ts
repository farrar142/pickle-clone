/**
 * 일하는 동안 사용자가 시작하는 직접 조작(명세 04 §8). api 가 적어 둔 뜻을 worker 가 안전한 자리(도구 호출 사이, 모델을
 * 부르기 전, 답을 마무리하기 전)에서 읽어, 모델이 `request_takeover` 를 부른 것과 같은 길로 넘긴다.
 */
import { REQUEST_TAKEOVER, type AgentCall } from '@pickle/agent';
import { liveAskKey } from '@pickle/protocol';
import type { Desk } from '../run/loop/desk.js';

const PREFIX = 'user-takeover:';

export const userCall = (seq: number): AgentCall => ({ id: `${PREFIX}${seq}`, name: REQUEST_TAKEOVER, input: {} });
export const isUserCall = (call: AgentCall): boolean => call.id.startsWith(PREFIX);

/** 사용자가 넘겨받겠다고 했고 지금 컴퓨터 화면이 있다. */
export async function userAsked(d: Desk): Promise<boolean> {
  if (!d.deps.live || d.pcMode || !d.session?.takeover) return false;
  return (await d.redis.exists(liveAskKey(d.taskId))) === 1;
}
