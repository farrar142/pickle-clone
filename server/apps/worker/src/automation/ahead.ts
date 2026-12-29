// 「온 거 있나 찾아보고 앞으로 오면 알려줘」: 찾기만 하고 차례가 끝나지 않게, 지켜보기의 답을 서버가 챙긴다(명세 11 §4).
import { CREATE_AUTOMATION, LOOK_UP, UPDATE_AUTOMATION, type AgentCall } from '@pickle/agent';
import { listAutomations, postMessage, triggerOf } from '@pickle/events';
import type { MailTopic } from '@pickle/protocol';
import { askedTopics, askedWordsIn } from '../connect/mask.js';
import type { ChatToolResult, FeatureDeps } from '../base/feature.js';
import { ALREADY_ON_FALLBACK } from './tools.js';

const ASKS_AHEAD = /(앞으로|이제부터|다음부터)[^.?!]*(알려|알림)|(오면|올\s*때마다)\s*(?:바로\s*|꼭\s*)?(알려|알림)/;
const LABELS: Record<MailTopic, string> = { money: '결제', health: '병원' };

export const AHEAD_TEXT = '찾기는 시작했다. 앞으로 오면 알려 달라는 부탁이 남았다. create_automation 을 부른다. 글은 쓰지 않는다.';
export const NOT_ON_TEXT = '앞으로 오는 것을 알리는 것은 아직 켜지 못했어요. 「… 메일 오면 알려줘」라고 다시 말해 주세요.';

/** 찾기만 부르고 지켜보기를 빠뜨린 응답. */
export const leftOutWatch = (calls: readonly AgentCall[], said: string): boolean =>
  ASKS_AHEAD.test(said) && calls.some((c) => c.name === LOOK_UP) && !calls.some((c) => c.name === CREATE_AUTOMATION || c.name === UPDATE_AUTOMATION);

/** 말한 것을 이미 지켜보는 자동화가 있으면 그 말. */
export async function alreadyWatching(deps: Pick<FeatureDeps, 'db'>, userId: string, said: string): Promise<string | null> {
  const topics = askedTopics([said]);
  for (const a of await listAutomations(deps.db, userId)) {
    const t = triggerOf(a);
    if (a.state !== 'on' || a.action !== 'notify' || t.type !== 'mail' || !t.from.every((w) => said.includes(w)) || (t.about && !said.includes(t.about))) continue;
    if (topics.length > 0 ? topics.every((x) => t.topics?.includes(x)) : t.from.length > 0 && !t.topics) return topics.length > 0 ? `${topics.map((x) => LABELS[x]).join('·')} 메일은 이미 지켜보고 있어요.` : `「${a.title}」 자동화로 이미 지켜보고 있어요.`;
  }
  return null;
}

/** 모델이 만들지 않았을 때 말에서 지을 수 있는 호출. 결제·병원처럼 주제를 말했을 때만이다. */
export function watchCall(said: string): AgentCall | null {
  if (askedTopics([said]).length === 0) return null;
  return { id: 'watch-ahead', name: CREATE_AUTOMATION, input: { quotes: [said.slice(0, 200).trim()], trigger: { type: 'mail', from: askedWordsIn(said) }, action: 'notify' } };
}

/**
 * 지켜보기를 마저 켜는 응답의 결과 뒤. 만들었거나 거절한 말풍선이 나갔으면 그것이 답이고, 아니면 서버가 말한다.
 */
export async function answerAhead(deps: FeatureDeps & { run(calls: AgentCall[]): Promise<ChatToolResult[]> }, o: { userId: string; messageId: string; said: string; results: readonly ChatToolResult[] }): Promise<void> {
  const made = (r: ChatToolResult) => r.call.name === CREATE_AUTOMATION && (r.noticed || r.fallback === ALREADY_ON_FALLBACK);
  let answer = o.results.find(made);
  if (!answer) {
    const call = watchCall(o.said);
    if (call) answer = (await deps.run([call])).find(made);
  }
  if (answer?.noticed) return;
  const text = answer ? ((await alreadyWatching(deps, o.userId, o.said)) ?? ALREADY_ON_FALLBACK) : NOT_ON_TEXT;
  await postMessage(deps.db, deps.redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text }, clientId: `watch:${o.messageId}` });
}
