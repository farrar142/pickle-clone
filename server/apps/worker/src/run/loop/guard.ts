/** 도구를 실행하기 앞의 검사. 막으면 모델이 받을 말을 낸다. 새 검사는 여기에 한 줄로 들어간다. */
import { judgePay, PAY_VERDICT_UNKNOWN, type AgentCall, type PayJudgeInput, type PayVerdict } from '@pickle/agent';
import { allowPeerPress, peerPress, PEER_BLOCKED_TEXT } from '@pickle/core/peer/task.js';
import { judgePress, seenPress, type Held, type Judged } from '@pickle/core/purchase/payGate.js';
import { ASK_FIRST_TEXT, LIMIT_BLOCKED_TEXT, pressesPayButton } from '@pickle/core/purchase/purchase.js';
import type { Desk } from './desk.js';
import type { State } from './state.js';

/** 부탁 작업의 승인이 묶이는 지금 호스트. 모르면 빈 글. */
export async function currentHost(d: Desk, s: State): Promise<string> {
  if (!d.session) return '';
  return d.session.vault ? d.session.vault.currentSite().then((site) => site.host, () => '') : s.lastHost;
}

/** 같은 화면의 같은 누름은 판정을 다시 쓴다. 누름이 일어난 뒤에는 `tool.ts` 가 비운다. */
export const payJudge = (d: Desk, s: State) => async (input: PayJudgeInput): Promise<PayVerdict> => {
  const key = JSON.stringify(input);
  const hit = s.payVerdicts.get(key);
  if (hit) return hit;
  const verdict = await judgePay(d.router, input);
  if (verdict !== PAY_VERDICT_UNKNOWN) s.payVerdicts.set(key, verdict);
  return verdict;
};

/** `pay`: 결제 판정의 결과를 담아 부른 쪽에 돌려준다. */
export async function guard(d: Desk, s: State, call: AgentCall, isAction: boolean, pay: { judged?: Judged } = {}): Promise<{ text: string; overLimit: boolean; press?: Held } | null> {
  if (s.limitRefused && isAction) return { text: LIMIT_BLOCKED_TEXT, overLimit: true };
  if (s.mustAsk && (call.name === 'browser_click' || call.name === 'browser_download') && pressesPayButton(call.input, s.messages)) return { text: ASK_FIRST_TEXT, overLimit: false };
  const press = d.peer ? peerPress(call.name, call.input, s.messages) : 'free';
  if (press !== 'free' && !(await allowPeerPress(d.db, { taskId: d.taskId, press, host: await currentHost(d, s), askedHosts: s.askedHosts, after: s.changedAt, at: d.now() }))) return { text: PEER_BLOCKED_TEXT, overLimit: false };
  // 서버 브라우저의 누름은 누르는 순간 실제 요소로 판정한다(tool.ts). 내 PC 의 브라우저는 여기서 본다.
  // 부탁 작업은 위의 더 엄한 관문이 본다. 내 PC 를 기다렸다 잇는 호출은 처음에 지났다.
  const sends = call.name === 'browser_click' || call.name === 'browser_download' || (call.name === 'browser_type' && submits(call.input));
  if (d.pcMode && !d.peer && s.pcResume?.callId !== call.id && sends) {
    pay.judged = await judgePress(d.db, { userId: d.userId, taskId: d.taskId, fromCall: d.task.fromCallId !== null || d.task.fromSuggestion, press: seenPress(call.name, call.input, s.messages, s.pageUrl ?? ''), after: s.changedAt, at: d.now(), judge: payJudge(d, s) });
    const { held } = pay.judged;
    if (held) return { text: held.text, overLimit: false, press: held };
  }
  return null;
}

const submits = (input: unknown): boolean => {
  const i = (input ?? {}) as { submit?: unknown; text?: unknown };
  return !!i.submit || (typeof i.text === 'string' && i.text.includes('\n'));
};
