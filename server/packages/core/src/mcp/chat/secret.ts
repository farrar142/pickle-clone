// 저장한 비밀 정보로 연결해 달라는 말(명세 23 §5): 그 항목을 고른 카드를 올린다. 누르기 전에는 쓰지 않고 접속하지 않는다.
import { jsonSchema, tool } from 'ai';
import { and, asc, desc, eq } from 'drizzle-orm';
import { mcpConnections, mcpUserServers, pendingActions, vaultItems, vaultKeys, type Db } from '@pickle/db';
import { raiseMcpCard, type McpAddPayload } from '../addCard.js';
import { savedKeyText, sayMcp } from '../say.js';
import { secretFits } from '../secretSource.js';
import type { McpChatItemMaker, McpTurn } from './item.js';

export const USE_SAVED_KEY = 'use_saved_key';

const secretTool = tool({
  description: '사용자가 비밀 정보(비밀 값)에 넣어 둔 키로 MCP 서버를 연결해 달라고 하면 부른다. 저장한 것을 고른 채인 연결 카드를 띄운다. 값을 쓰지 않고 접속하지 않는다.',
  inputSchema: jsonSchema({ type: 'object', properties: { server: { type: 'string', description: '사용자가 말한 서버 이름. 말하지 않았으면 비운다' } }, additionalProperties: false }),
});

interface Target {
  url: string;
  name: string;
  host: string;
  connected?: boolean;
}

/** 주소는 모델에게서 받지 않는다: 열린 연결 카드와 「다시 연결」인 내 서버의 것만 쓴다. 최근 카드가 앞이다. */
async function targetsOf(db: Db, userId: string): Promise<Target[]> {
  const cards = await db.select({ payload: pendingActions.payload }).from(pendingActions).where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'mcp_add'), eq(pendingActions.state, 'open'))).orderBy(desc(pendingActions.createdAt));
  const lost = await db
    .select({ name: mcpUserServers.name, url: mcpUserServers.url })
    .from(mcpUserServers)
    .innerJoin(mcpConnections, and(eq(mcpConnections.userId, mcpUserServers.userId), eq(mcpConnections.serverId, mcpUserServers.id), eq(mcpConnections.status, 'reconnect')))
    .where(eq(mcpUserServers.userId, userId));
  const all: Target[] = [...cards.map((c) => c.payload as McpAddPayload), ...lost.map((s) => ({ ...s, host: new URL(s.url).host }))].map(({ url, name, host }) => ({ url, name, host }));
  return all.filter((t, i) => all.findIndex((o) => o.url === t.url) === i);
}

/** 말에 적은 이름, 사이트를 적어 둔 하나, 하나뿐인 것 차례로 고른다. 못 고르면 비운다. */
function chooseSecret<T extends { label: string | null; sites: string[] | null }>(fit: T[], said: string): T | undefined {
  const only = (list: T[]) => (list.length === 1 ? list[0] : undefined);
  return only(fit.filter((s) => s.label && said.includes(s.label))) ?? only(fit.filter((s) => s.sites?.length)) ?? only(fit);
}

export async function raiseSavedKeyCard(turn: McpTurn, target: Target): Promise<{ ok: boolean; text: string; endsTurn: boolean }> {
  const { deps, ctx } = turn;
  const { userId } = ctx;
  const [key] = await deps.db.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, userId)).limit(1);
  const secrets = key
    ? await deps.db
        .select({ id: vaultItems.id, label: vaultItems.label, sites: vaultItems.sites })
        .from(vaultItems)
        .where(and(eq(vaultItems.userId, userId), eq(vaultItems.kind, 'secret'), eq(vaultItems.keyId, key.keyId)))
        .orderBy(asc(vaultItems.createdAt))
    : [];
  const fit = secrets.filter((s) => secretFits(s.sites, target.url));
  const picked = chooseSecret(fit, ctx.userText);
  const text = savedKeyText({ ...(picked ? { label: picked.label ?? '비밀 정보' } : {}), fits: fit.length > 0, host: new URL(target.url).hostname });
  await sayMcp(deps, { userId, clientId: `mcp-saved-key:${ctx.messageId}`, text, record: '저장한 비밀 정보를 고를 연결 카드를 올림' });
  await raiseMcpCard(deps, { userId, ...target, key: true, ...(picked ? { secretId: picked.id } : {}) });
  return { ok: true, endsTurn: true, text: '연결 카드를 올리고 채팅에 말했다. 아직 연결하지 않았다.' };
}

/** 말에 주소가 있으면 `add_mcp_server` 가 받는다. 여기는 카드나 끊긴 서버가 이미 있을 때다. */
export const secretItem: McpChatItemMaker = async (turn) => {
  const { deps, ctx } = turn;
  if (!turn.adds || turn.offers || ctx.call) return null;
  const targets = await targetsOf(deps.db, ctx.userId);
  if (targets.length === 0) return null;
  return {
    tools: { [USE_SAVED_KEY]: secretTool },
    guides: [`- ${targets.map((t) => t.name).join(', ')} 를 비밀 정보에 넣어 둔 키로 연결해 달라고 하면 ${USE_SAVED_KEY} 를 부른다.`],
    async run(call) {
      const { server } = (call.input ?? {}) as { server?: unknown };
      const named = typeof server === 'string' ? targets.find((t) => t.name === server) : undefined;
      // 이름이 없으면 가장 최근에 띄운 카드의 서버다.
      return { call, ...(await raiseSavedKeyCard(turn, named ?? targets[0]!)) };
    },
  };
};
