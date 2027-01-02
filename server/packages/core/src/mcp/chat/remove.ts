// `remove_mcp_server`: 말로 끊고 저장한 설정을 지운다(명세 23 §2). 사용자가 더한 서버만이다.
import { jsonSchema, tool } from 'ai';
import { and, desc, eq, isNull, lt, notLike, or } from 'drizzle-orm';
import { messages, notRewound } from '@pickle/db';
import { quotableText } from '@pickle/protocol';
import type { ChatToolContext, FeatureDeps } from '../../base/feature.js';
import { detachMcp } from '../attach.js';
import { sayMcp } from '../say.js';
import { maybePasted, userServerRows, type McpUserServerRow } from '../userServers.js';
import type { McpChatItemMaker } from './item.js';

export const REMOVE_MCP = 'remove_mcp_server';

const removeTool = tool({
  description: '사용자가 더한 MCP 서버의 연결을 끊고 저장한 설정을 지운다. 사용자가 끊거나 지워 달라고 말했을 때만 부른다. 어느 서버인지 말에 없으면 server 를 비운다(되묻는 일은 도구가 한다).',
  inputSchema: jsonSchema({
    type: 'object',
    properties: {
      server: { type: 'string', description: '지울 서버의 이름' },
      quote: { type: 'string', description: '지워 달라는 사용자의 말을 그대로 옮긴 것' },
    },
    required: ['quote'],
    additionalProperties: false,
  }),
});

/** 되물음 말풍선의 `client_id` 앞머리. 다음 차례가 이것으로 답하는 차례인지 안다. */
const ASKED = 'mcp-which:';

/** 이번 말이 서버를 되물은 데 답한 것이면 그 물음 바로 앞의 사용자 말, 아니면 null. */
async function saidBeforeAsked(deps: FeatureDeps, ctx: ChatToolContext): Promise<string | null> {
  const [mine] = await deps.db.select({ seq: messages.seq }).from(messages).where(and(notRewound, eq(messages.id, ctx.messageId), eq(messages.userId, ctx.userId)));
  if (!mine) return null;
  const texts = (role: 'user' | 'pickle', before: number) => [eq(messages.userId, ctx.userId), eq(messages.role, role), eq(messages.kind, 'text'), lt(messages.seq, before)];
  const [asked] = await deps.db.select({ seq: messages.seq, clientId: messages.clientId }).from(messages).where(and(notRewound, ...texts('pickle', mine.seq!))).orderBy(desc(messages.seq)).limit(1);
  if (!asked?.clientId?.startsWith(ASKED)) return null;
  const [said] = await deps.db
    .select({ body: messages.body })
    .from(messages)
    .where(and(notRewound, ...texts('user', asked.seq!), or(isNull(messages.clientId), and(notLike(messages.clientId, 'choice:%'), notLike(messages.clientId, 'perm:%'), notLike(messages.clientId, 'call:%')))))
    .orderBy(desc(messages.seq))
    .limit(1);
  return said ? quotableText(said.body) : '';
}

const squeezed = (text: string) => text.toLowerCase().replace(/\s/g, '');
const hostOf = (row: McpUserServerRow) => new URL(row.url).host;

/** 말에 이 서버의 이름이나 호스트가 있다. */
const named = (said: string, row: McpUserServerRow): boolean => [row.name, hostOf(row)].some((word) => squeezed(said).includes(squeezed(word)));

export const removeItem: McpChatItemMaker = async ({ deps, ctx, adds, settings }) => {
  if (ctx.call || !adds) return null;
  const rows = await userServerRows(deps.db, ctx.userId);
  if (rows.length === 0) return null;
  return {
    tools: { [REMOVE_MCP]: removeTool },
    guides: [`- 사용자가 더한 MCP 서버: ${rows.map((r) => `${r.name}(${hostOf(r)})`).join(', ')}. 이 서버를 끊거나 지워 달라는 말에는 ${REMOVE_MCP} 를 부른다.`],
    async run(call) {
      const fail = (text: string) => ({ call, ok: false, text });
      const { server, quote } = (call.input ?? {}) as { server?: unknown; quote?: unknown };
      const said = typeof quote === 'string' ? quote.trim() : '';
      const before = await saidBeforeAsked(deps, ctx);
      if ([...said].length < 2 || ![ctx.userText, before ?? ''].some((text) => text.includes(said))) return fail('지워 달라는 말이 사용자의 말에 없어 지우지 않았다. 사용자가 말했을 때만 부른다.');
      const asked = typeof server === 'string' ? server.trim() : '';
      const target = asked ? rows.find((r) => squeezed(r.name) === squeezed(asked) || hostOf(r) === asked) : rows.length === 1 ? rows[0] : undefined;
      if (asked && !target) return fail(`그런 MCP 서버가 없어 지우지 않았다. 더한 서버: ${rows.map((r) => r.name).join(', ')}`);
      // 옮겨 온 글일 수 있는 말(접속과 같은 판정)이나 바깥 글을 읽은 차례에는 지우지 않는다: 인용은 말에 있어도 부르게 한 것이 그 글일 수 있다.
      // 여럿이거나 되물은 뒤면 이번 말이 가리키는 것만 지운다.
      if (!target || ctx.latest?.read || maybePasted(ctx.userText, settings.user.allowHosts) || ((before !== null || rows.length > 1) && !named(ctx.userText, target))) {
        await sayMcp(deps, { userId: ctx.userId, clientId: `${ASKED}${ctx.messageId}`, text: `어느 서버를 지울까요?\n${rows.map((r) => r.name).join(', ')}` });
        return { call, ok: true, endsTurn: true, text: '어느 서버인지 채팅에서 물었다. 아직 지우지 않았다.' };
      }
      await detachMcp({ db: deps.db, redis: deps.redis, queue: deps.queues.connect }, ctx.userId, target.id);
      return { call, ok: true, text: `${target.name} 연결과 저장한 설정을 지웠다. 지웠다고 말하고, 비밀 정보에 저장해 둔 값은 그대로 있다고 함께 말한다.` };
    },
  };
};
