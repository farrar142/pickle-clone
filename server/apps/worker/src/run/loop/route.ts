/** 루프의 단계와, 모델이 부른 도구를 어느 단계가 받는지. */
import { ASK_PERMISSION, CHOOSE_LOGIN_METHOD, CONFIRM_ON_DEVICE, isLoginTool, isVaultRequestName, REQUEST_TAKEOVER, type AgentCall } from '@pickle/agent';
import { isScreenTool } from '@pickle/pc-protocol';
import { calledScreen } from '../../base/history.js';
import { StepLimitError } from './base.js';
import type { Desk } from './desk.js';
import type { State } from './state.js';

/** `end` 는 job 을 끝낸다(대기에 남았거나 다른 큐로 갔거나 닫혔다). `finish` 는 답을 마무리한다. `pause` 는 사람을 기다리려 멈출 때다. */
export type Step = 'think' | 'tool' | 'ask' | 'takeover' | 'pause' | 'finish' | 'end';

/** 입력·허락을 여쭌 단계(재개 알림의 「한 일」에서도 뺀다). */
export const isAsk = (d: Desk, name: string): boolean => (!d.login || isLoginTool(name)) && (name === ASK_PERMISSION || (name === REQUEST_TAKEOVER && !d.pcMode) || name === 'pc_wait' || (d.login !== undefined && name === CONFIRM_ON_DEVICE) || (d.vault !== undefined && (isVaultRequestName(name) || name === CHOOSE_LOGIN_METHOD)));

export const handOverOf = (d: Desk, pending: AgentCall[]): AgentCall | undefined => (d.deps.live && !d.pcMode && !d.login ? pending.find((c) => c.name === REQUEST_TAKEOVER) : undefined);

export const route = (d: Desk, s: State): Step => (s.pending.length === 0 ? 'think' : handOverOf(d, s.pending) ? 'takeover' : s.pending.some((c) => isAsk(d, c.name)) ? 'ask' : 'tool');

/** 도구를 실행하기 전의 한도. 화면 도구를 쓴 작업은 두 배다(명세 10 §9). */
export function checkStepLimit(d: Desk, s: State): void {
  const limit = d.screen && (calledScreen(s.messages) || s.pending.some((c) => isScreenTool(c.name))) ? d.maxSteps * 2 : d.maxSteps;
  if (s.seq - s.stepBase + s.pending.length > limit) throw new StepLimitError(`도구 호출이 ${limit}번을 넘는다`);
}
