import { jsonSchema, tool } from 'ai';
import { and, desc, eq, lt } from 'drizzle-orm';
import type { AgentCall } from '@pickle/agent';
import { messages, notRewound } from '@pickle/db';
import { insertCard, publishEnvelope } from '@pickle/events';
import { SCREEN_CARD_REF, type ScreenCardState } from '@pickle/protocol';
import type { ChatToolResult, WorkerFeature } from '../base/feature.js';
import { onlyOneRequest } from '../base/oneRequest.js';

/** 대화 되돌리기 도구(명세 18 §5). 지우지 않고 확인 카드만 올린다. 지우는 것은 사용자가 누른 뒤의 `POST /v1/messages/{id}/rewind` 다. */
export const REWIND = 'rewind_conversation';

export const REWIND_DESCRIPTION =
  '사용자가 대화를 지워 달라고 분명히 말할 때만 부른다. 「취소해」「그만」은 cancel_work 이고, 함께 말한 취소는 그 도구를 따로 부른다. quote 로 사용자가 전에 한 말을 찾아(「방금 말」「마지막 부탁」은 바로 앞의 말) 그 말을 보이는 확인 카드를 올린다. 카드의 내용: 「이 말부터 뒤의 대화에서만 사라져요. 피클이 기억한 내용은 남아 있으니, 지우려면 「기억」에서 지워 주세요. 작업·보낸 것·예약은 취소되지 않고, 지운 대화는 되살릴 수 없어요.」 단추를 누르기 전에는 지워지지 않으니 지웠다고 말하지 않는다.';

const rewindToolSet = () => ({
  [REWIND]: tool({
    description: REWIND_DESCRIPTION,
    inputSchema: jsonSchema({
      type: 'object',
      properties: { quote: { type: 'string', description: '지우기 시작할 사용자의 말에 들어 있는 글이나 낱말. 바로 앞의 말이면 「방금 말」' } },
      required: ['quote'],
      additionalProperties: false,
    }),
  }),
});

/** 카드에 보이는 고른 말의 길이. */
const SHOWN_MAX = 40;
/** 찾아보는 최근 내 말의 수. */
const SEARCHED = 500;
/** 도구 결과에 싣는 후보의 수. */
const CANDIDATES = 5;

/** 「바로 앞」을 가리키는 말. */
const LATEST = /마지막|방금|직전|\blast\b|直前|最後|さっき/i;
/** 무슨 말인지 가리지 못하는 낱말. */
const EMPTY_WORD = /^(?:아까|전에|마지막|방금|직전|얘기|이야기|말|말한|말했던|한|했던|부탁|부탁한|대화|내|내가|그|이|저|거|것|관련|부분|지워|지워줘|줘|last|message|直前|最後|さっき)$/i;
const PARTICLE = /(?:부터|까지|에서|에게|한테|으로|에|을|를|은|는|이|가|의|도|로|랑)$/;

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();
const clip = (text: string): string => {
  const chars = [...text.replace(/\s+/g, ' ')];
  return chars.length > SHOWN_MAX ? `${chars.slice(0, SHOWN_MAX).join('')}…` : chars.join('');
};
/** 조사와 뜻 없는 낱말을 뺀 낱말. 두 글자 낱말은 조사를 떼지 않는다(「날씨」·「회의」). */
const wordsOf = (quote: string): string[] =>
  (flat(quote).match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((w) => !EMPTY_WORD.test(w))
    .map((w) => (w.length > 2 ? w.replace(PARTICLE, '') : w))
    .filter((w) => !EMPTY_WORD.test(w));

/** [said](최근 것부터)에서 [quote] 가 가리키는 말. 하나면 정해진 것이고 여럿이면 후보다. */
function pointedAt<T extends { text: string }>(said: T[], quote: string): T[] {
  const wanted = flat(quote);
  if (!wanted) return [];
  const words = wordsOf(quote);
  if (words.length === 0 && LATEST.test(quote)) return said.slice(0, 1);
  const whole = said.filter((m) => flat(m.text) === wanted);
  if (whole.length === 1) return whole;
  const containing = said.filter((m) => flat(m.text).includes(wanted));
  if (containing.length > 0) return containing;
  const scored = said.map((m) => ({ m, score: words.filter((w) => flat(m.text).includes(w)).length }));
  const best = Math.max(0, ...scored.map((s) => s.score));
  return best > 0 ? scored.filter((s) => s.score === best).map((s) => s.m) : [];
}

export const rewindFeature: WorkerFeature = {
  name: 'rewind',
  async chatTools({ db, redis }, ctx) {
    // 사용자의 말이 없는 차례(통화·둘러보기)에는 도구를 주지 않는다.
    if (!ctx.userText) return null;
    /** 지금 부탁한 말보다 앞의 내 말. 최근 것부터. */
    const earlier = async () => {
      const [current] = await db.select({ seq: messages.seq }).from(messages).where(and(notRewound, eq(messages.id, ctx.messageId), eq(messages.userId, ctx.userId)));
      if (current?.seq == null) return [];
      const rows = await db
        .select({ id: messages.id, body: messages.body })
        .from(messages)
        .where(and(notRewound, eq(messages.userId, ctx.userId), eq(messages.role, 'user'), eq(messages.kind, 'text'), lt(messages.seq, current.seq)))
        .orderBy(desc(messages.seq))
        .limit(SEARCHED);
      return rows.map((r) => ({ id: r.id, text: String((r.body as { text?: string }).text ?? '') })).filter((r) => r.text);
    };
    const run = async (call: AgentCall): Promise<ChatToolResult> => {
      const quote = String((call.input as { quote?: unknown } | null)?.quote ?? '').trim();
      const said = await earlier();
      const found = pointedAt(said, quote);
      if (found.length !== 1) {
        // 낱말이 겹치지 않아도 뜻이 같을 수 있다(띄어쓰기 없는 말, 「밥」과 「점심」): 바로 앞의 말을 보여 모델이 고르게 한다.
        const list = (found.length > 1 ? found : said).slice(0, CANDIDATES).map((m, i) => `${i + 1}) 「${clip(m.text)}」`).join(' ');
        const head = found.length > 1 ? '맞는 말이 여럿이다' : '그 말을 찾지 못했다';
        const next = list ? ` 후보(최근 것부터): ${list}. 부탁에 맞는 것이 분명하면 그 말의 글을 quote 에 그대로 넣어(끝의 … 는 빼고) 다시 부르고, 아니면 어느 말인지 짧게 묻는다.` : ' 어느 말부터 지울지 묻는다.';
        return { call, ok: false, text: `${head}. 카드를 올리지 않았다.${next}` };
      }
      const state: ScreenCardState = { target: 'rewind', text: `「${clip(found[0]!.text)}」부터 지울까요?`, buttonLabel: '이 말부터 지우기', query: found[0]!.id };
      const { envs } = await db.transaction((tx) => insertCard(tx, { userId: ctx.userId, bundleRef: SCREEN_CARD_REF, state }));
      for (const env of envs) await publishEnvelope(redis, ctx.userId, env);
      return { call, ok: true, noticed: true, answersAll: onlyOneRequest(ctx.userText), text: '확인 카드를 올렸다. 아직 지운 것은 없다. 지웠다고 말하지 않는다.' };
    };
    return {
      tools: rewindToolSet(),
      async run(calls: AgentCall[]) {
        const out: ChatToolResult[] = [];
        for (const c of calls) out.push(await run(c));
        return out;
      },
    };
  },
};
