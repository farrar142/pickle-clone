/**
 * 일하는 동안 사용자가 시작하는 직접 조작(명세 04 §8). api 가 적어 둔 뜻을 worker 가 안전한 자리(도구 호출 사이, 모델을
 * 부르기 전, 답을 마무리하기 전)에서 읽어, 모델이 `request_takeover` 를 부른 것과 같은 길로 넘긴다.
 */
import { REQUEST_TAKEOVER, type AgentCall } from '@pickle/agent';
import { LIVE_ASK_FULL, liveAskKey } from '@pickle/protocol';
import { DEFAULT_PERMISSION_LIMITS } from '@pickle/core/task/permission.js';
import type { Desk } from './desk.js';
import { holdingRoom, liveNow, takeoverCap } from '../../task/takeover.js';

const PREFIX = 'user-takeover:';

export const userCall = (seq: number): AgentCall => ({ id: `${PREFIX}${seq}`, name: REQUEST_TAKEOVER, input: {} });
export const isUserCall = (call: AgentCall): boolean => call.id.startsWith(PREFIX);

/**
 * 사용자가 넘겨받겠다고 했을 때 지금 넘길 수 있는가. 화면을 건드리지 않고 본다.
 * `busy` 는 다른 넘기기·대기가 자리를 쥔 것이라 기다리면 풀린다. `none` 은 뜻이 없거나 이 화면으로는 못 넘긴다.
 */
export async function userRoom(d: Desk): Promise<'open' | 'busy' | 'none'> {
  const { live } = d.deps;
  const session = d.session;
  // 연결 작업의 화면은 넘기지 않는다(명세 23 §7).
  if (!live || d.pcMode || d.login || d.computerGone || !session?.takeover) return 'none';
  if ((await d.redis.exists(liveAskKey(d.taskId))) !== 1) return 'none';
  if (session.alive && !(await session.alive())) return 'none';
  const now = d.now();
  if (!takeoverCap(await liveNow(d.db, live), session.takeover, now) || !session.takeover.screen.frontHost()) return 'none';
  if (await holdingRoom(d.db, { ...DEFAULT_PERMISSION_LIMITS, ...d.deps.permission }, now)) return 'open';
  // 앱이 자리를 기다리는 중임을 보인다.
  await d.redis.set(liveAskKey(d.taskId), LIVE_ASK_FULL, 'KEEPTTL', 'XX');
  return 'busy';
}

export const userAsked = async (d: Desk): Promise<boolean> => (await userRoom(d)) === 'open';
