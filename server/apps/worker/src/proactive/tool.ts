// 제안에 말로 답하기(명세 22 §4). 안내문에는 id·종류·받은 때만 싣는다: 메일에서 온 글은 싣지 않는다.
import { and, asc, eq, sql } from 'drizzle-orm';
import { ANSWER_SUGGESTION, answerSuggestionToolSet, type AgentCall } from '@pickle/agent';
import type { ChatToolContext, ChatTools, FeatureDeps } from '@pickle/core/base/feature.js';
import { pendingActions, users } from '@pickle/db';
import { quoted } from '../connect/calendarCard.js';
import { acceptSuggestion } from './answer.js';
import { moveSuggestion, type SuggestionPayload } from './suggestions.js';

const ERRAND_NAMES = { refund: '환불', booking: '예약', cancel: '해지', claim: '보상 청구', other: '기타' } as const;

/** 말로 답할 것이 있는 제안. 답장이 없는 일정 제안은 일정 카드의 단추만 있다. */
const answerable = (p: SuggestionPayload): boolean => p.type === 'reply' || p.type === 'errand' || p.type === 'clash' || (p.type === 'event' && p.reply === true);

const openOf = async (deps: FeatureDeps, userId: string) =>
  (
    await deps.db
      .select()
      .from(pendingActions)
      .where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'suggestion'), eq(pendingActions.state, 'open')))
      .orderBy(asc(pendingActions.createdAt))
  ).filter((a) => answerable(a.payload as SuggestionPayload));

const kindOf = (p: SuggestionPayload): string => (p.type === 'clash' ? '겹친 일정 옮기기' : p.type === 'errand' ? `맡길 일(${ERRAND_NAMES[p.errand ?? 'other']} 알아보기)` : '답장 초안');

async function answer(deps: FeatureDeps, ctx: ChatToolContext, call: AgentCall): Promise<{ ok: boolean; text: string }> {
  const input = call.input as { id?: unknown; accept?: unknown };
  if (!quoted(input, [ctx.userText])) return { ok: false, text: 'quote 가 이번 사용자의 말에 없어 실행하지 않았다. 사용자의 말을 그대로 옮긴다.' };
  const action = (await openOf(deps, ctx.userId)).find((a) => a.id === input.id);
  if (!action) return { ok: false, text: '그 id 의 열린 제안이 없다.' };
  if (input.accept !== true) {
    await moveSuggestion(deps, ctx.userId, action.id, ['open'], 'dismissed', '닫았어요');
    return { ok: true, text: '제안을 닫았다.' };
  }
  await deps.db.update(pendingActions).set({ payload: sql`${pendingActions.payload} || ${JSON.stringify({ approvedAt: deps.now().toISOString() })}::jsonb` }).where(eq(pendingActions.id, action.id));
  if (!(await moveSuggestion(deps, ctx.userId, action.id, ['open'], 'approved', '하는 중이에요'))) return { ok: false, text: '이미 처리된 제안이다.' };
  await acceptSuggestion(deps, { userId: ctx.userId, actionId: action.id, messageId: ctx.messageId });
  const [after] = await deps.db.select({ state: pendingActions.state }).from(pendingActions).where(eq(pendingActions.id, action.id));
  if (after?.state !== 'done') return { ok: true, text: '하지 못했다. 사용자에게 알릴 것은 이미 말풍선이나 카드로 나갔다.' };
  const { type } = action.payload as SuggestionPayload;
  if (type === 'clash') return { ok: true, text: '어느 일정을 언제로 옮길지 묻는 말풍선이 나갔다. 아직 옮기지 않았다.' };
  return { ok: true, text: type === 'errand' ? '일을 맡았고 작업 카드가 떴다.' : '답장 초안 카드를 올렸다. 아직 보내지 않았다.' };
}

export async function suggestionTools(deps: FeatureDeps, ctx: ChatToolContext): Promise<ChatTools | null> {
  // 통화의 말로는 받지 않는다.
  if (ctx.call || !ctx.userText) return null;
  const open = await openOf(deps, ctx.userId);
  if (open.length === 0) return null;
  const [u] = await deps.db.select({ timeZone: users.timezone }).from(users).where(eq(users.id, ctx.userId));
  const at = new Intl.DateTimeFormat('ko-KR', { timeZone: u?.timeZone ?? 'Asia/Seoul', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const list = open.map((a) => `- id ${a.id}: ${kindOf(a.payload as SuggestionPayload)}, ${at.format(a.createdAt)}에 받음`).join('\n');
  return {
    tools: answerSuggestionToolSet(),
    guides: [
      `먼저 말하기의 열린 제안이 있다. 사용자가 그 제안에 말로 답하면(「응, 써 줘」「괜찮아」) ${ANSWER_SUGGESTION} 를 부른다. 열린 것이 여럿이고 어느 것인지 가릴 수 없으면 부르지 말고 묻는다.\n${list}`,
    ],
    plain: true,
    run: async (calls: AgentCall[]) => {
      const out = [];
      for (const call of calls) out.push({ call, ...(await answer(deps, ctx, call)) });
      return out;
    },
  };
}
