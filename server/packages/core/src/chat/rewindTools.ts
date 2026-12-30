import { jsonSchema, tool } from 'ai';
import { and, eq, lt, sql } from 'drizzle-orm';
import type { AgentCall } from '@pickle/agent';
import { messages, notRewound } from '@pickle/db';
import { insertCard, publishEnvelope } from '@pickle/events';
import { SCREEN_CARD_REF, type ScreenCardState } from '@pickle/protocol';
import type { ChatToolResult, WorkerFeature } from '../base/feature.js';
import { onlyOneRequest } from '../base/oneRequest.js';

/** 대화 되돌리기 도구(명세 18 §5). 지우지 않고 확인 카드만 올린다. 지우는 것은 사용자가 누른 뒤의 `POST /v1/messages/{id}/rewind` 다. */
export const REWIND = 'rewind_conversation';

const DESCRIPTION =
  '사용자가 대화를 지워 달라고 분명히 말할 때만 부른다. 「취소해」「그만」은 cancel_work 이고, 함께 말한 취소는 그 도구를 따로 부른다. quote 로 사용자가 전에 한 말을 찾아 그 말을 보이는 확인 카드를 올린다. 카드의 내용: 「이 말부터 뒤의 대화가 안 보여요. 기억과 기록은 남고 기억은 따로 지워야 해요. 작업·보낸 것·예약은 취소되지 않아요. 되살릴 수 없어요.」 단추를 누르기 전에는 지워지지 않으니 지웠다고 말하지 않는다.';

const rewindToolSet = () => ({
  [REWIND]: tool({
    description: DESCRIPTION,
    inputSchema: jsonSchema({
      type: 'object',
      properties: { quote: { type: 'string', description: '지우기 시작할 사용자의 말에 그대로 들어 있는 글' } },
      required: ['quote'],
      additionalProperties: false,
    }),
  }),
});

/** 카드에 보이는 고른 말의 길이. */
const SHOWN_MAX = 40;

export const rewindFeature: WorkerFeature = {
  name: 'rewind',
  async chatTools({ db, redis }, ctx) {
    // 사용자의 말이 없는 차례(통화·둘러보기)에는 도구를 주지 않는다.
    if (!ctx.userText) return null;
    const find = async (quote: string) => {
      const [current] = await db.select({ seq: messages.seq }).from(messages).where(and(notRewound, eq(messages.id, ctx.messageId), eq(messages.userId, ctx.userId)));
      if (current?.seq == null || !quote) return [];
      return db
        .select({ id: messages.id, body: messages.body })
        .from(messages)
        .where(and(notRewound, eq(messages.userId, ctx.userId), eq(messages.role, 'user'), eq(messages.kind, 'text'), lt(messages.seq, current.seq), sql`position(lower(${quote}) in lower(${messages.body} ->> 'text')) > 0`))
        .limit(2);
    };
    const run = async (call: AgentCall): Promise<ChatToolResult> => {
      const quote = String((call.input as { quote?: unknown } | null)?.quote ?? '').trim();
      const found = await find(quote);
      if (found.length !== 1) {
        return { call, ok: false, text: `${found.length === 0 ? '그 말을 찾지 못했다' : '맞는 말이 여럿이다'}. 카드를 올리지 않았다. 어느 말부터 지울지 묻는다.` };
      }
      const said = [...String((found[0]!.body as { text?: string }).text).replace(/\s+/g, ' ')];
      const state: ScreenCardState = { target: 'rewind', text: `「${said.length > SHOWN_MAX ? `${said.slice(0, SHOWN_MAX).join('')}…` : said.join('')}」부터 지울까요?`, buttonLabel: '이 말부터 지우기', query: found[0]!.id };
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
