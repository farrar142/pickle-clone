// `check_mcp_connection`: 「했어」에 기다리는 승인의 결과를 답한다(명세 23 §4). 승인 서버에는 따로 묻지 않고 다음 자동 폴링을 기다린다.
import { jsonSchema, tool } from 'ai';
import { and, desc, eq, gt } from 'drizzle-orm';
import { mcpConnections, mcpDeviceFlows, mcpUserServers } from '@pickle/db';
import type { FeatureDeps } from '../../base/feature.js';
import { deviceChannel, type DeviceFlowOAuth } from '../devicePoll.js';
import type { McpChatItemMaker } from './item.js';

export const CHECK_MCP = 'check_mcp_connection';

const checkTool = tool({
  description: '기다리는 MCP 로그인 승인이 끝났는지 확인한다. 사용자가 승인했다고 말하거나 됐는지 물을 때 부른다.',
  inputSchema: jsonSchema({ type: 'object', properties: {}, additionalProperties: false }),
});

/** 폴링 job 이 늦어도 이만큼은 더 기다린다. */
const LATE_SECONDS = 15;

interface Waiting {
  id: string;
  serverId: string;
  name: string;
  round: number;
  intervalSeconds: number;
  /** 끝을 채팅에 고정 문구로 말하는 흐름이다. */
  chat: boolean;
}

/** 다음 폴링이 끝나거나 흐름이 없어질 때까지 기다려 결과를 본다. */
async function outcome(deps: FeatureDeps, userId: string, flow: Waiting): Promise<'connected' | 'pending' | 'ended'> {
  const row = async () => (await deps.db.select({ round: mcpDeviceFlows.round }).from(mcpDeviceFlows).where(eq(mcpDeviceFlows.id, flow.id)))[0];
  const listener = deps.redis.duplicate();
  let timer: NodeJS.Timeout | undefined;
  try {
    const polled = new Promise<void>((resolve) => listener.once('message', () => resolve()));
    // 먼저 듣고 나서 읽는다: 그 사이에 끝난 폴링을 놓치지 않는다.
    await listener.subscribe(deviceChannel(flow.id));
    if ((await row())?.round === flow.round) {
      await Promise.race([polled, new Promise<void>((resolve) => (timer = setTimeout(resolve, (flow.intervalSeconds + LATE_SECONDS) * 1000)))]);
    }
  } finally {
    clearTimeout(timer);
    listener.disconnect();
  }
  if (await row()) return 'pending';
  const [connection] = await deps.db.select({ status: mcpConnections.status }).from(mcpConnections).where(and(eq(mcpConnections.userId, userId), eq(mcpConnections.serverId, flow.serverId)));
  return connection?.status === 'connected' ? 'connected' : 'ended';
}

export const checkItem: McpChatItemMaker = async ({ deps, ctx }) => {
  if (ctx.call) return null;
  const waiting: Waiting[] = (
    await deps.db
      .select({ flow: mcpDeviceFlows, name: mcpUserServers.name })
      .from(mcpDeviceFlows)
      .innerJoin(mcpUserServers, and(eq(mcpUserServers.id, mcpDeviceFlows.serverId), eq(mcpUserServers.userId, mcpDeviceFlows.userId)))
      .where(and(eq(mcpDeviceFlows.userId, ctx.userId), gt(mcpDeviceFlows.expiresAt, deps.now())))
      .orderBy(desc(mcpDeviceFlows.expiresAt))
  ).map(({ flow, name }) => ({ id: flow.id, serverId: flow.serverId, name, round: flow.round, intervalSeconds: flow.intervalSeconds, chat: !!(flow.oauth as DeviceFlowOAuth).chat }));
  if (waiting.length === 0) return null;
  return {
    tools: { [CHECK_MCP]: checkTool },
    guides: [`- ${waiting.map((w) => w.name).join(', ')} 의 로그인 승인을 기다리는 중이다. 「했어」·「승인했는데?」처럼 승인했다고 말하거나 됐는지 물으면 ${CHECK_MCP} 를 부른다.`],
    async run(call) {
      const found = await Promise.all(waiting.map(async (flow) => ({ flow, is: await outcome(deps, ctx.userId, flow) })));
      const lines = found.map(({ flow, is }) =>
        is === 'connected'
          ? `${flow.name}: 연결됨. 도구 안내는 채팅에 따로 나온다. 연결됐다고만 짧게 말한다.`
          : is === 'pending'
            ? `${flow.name}: 아직. 승인이 아직 확인되지 않았다고 말한다.`
            : `${flow.name}: 승인이 만료됐거나 거절돼 연결하지 못했다.`,
      );
      // 끝난 것은 고정 문구로 이미 말했다.
      return { call, ok: true, text: lines.join('\n'), ...(found.every((f) => f.is === 'ended' && f.flow.chat) ? { endsTurn: true } : {}) };
    },
  };
};
