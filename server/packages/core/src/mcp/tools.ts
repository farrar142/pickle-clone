import { jsonSchema, tool, type ToolSet } from 'ai';
import { lt, eq } from 'drizzle-orm';
import type { AgentCall } from '@pickle/agent';
import { mcpConnections, mcpFlows } from '@pickle/db';
import type { ConnectJob } from '@pickle/queues';
import type { VaultRecord } from '@pickle/vault';
import type { FeatureDeps, ToolConfirm, WorkerFeature } from '../base/feature.js';
import { markTask, readNow, taskMarks } from '../base/marks.js';
import { callMcp, mcpEntries, MCP_MAX_DESCRIPTION, needsCard, toolHash, type McpEntry } from './calls.js';
import { expireCard, expireDisconnected } from './cards.js';
import type { McpTool } from './client.js';
import { releaseRecord } from './connection.js';
import { guardedFetch } from './fetch.js';
import { loadMcpSettings, type McpSettings } from './servers.js';

/** 연결한 MCP 서버의 도구(명세 18 §9). 도구가 없으면 모델에 보이지 않는다. */
export function createMcpFeature(settings: McpSettings): WorkerFeature {
  const fetch = guardedFetch(settings);
  return {
    name: 'mcp',
    connectJobs: {
      async mcp_release(deps, job: Extract<ConnectJob, { kind: 'mcp_release' }>) {
        // 철회하는 것이 끊기다. 다시 연결해 옛 토큰을 버릴 때는 카드를 둔다.
        if (job.revoke) await expireDisconnected(deps, job.userId, job.serverId);
        if (!deps.vault) return;
        const server = settings.servers.find((s) => s.id === job.serverId);
        await releaseRecord(deps.vault, { userId: job.userId, record: job.record as VaultRecord, server, fetch, revoke: job.revoke, context: `${server?.name ?? job.serverId} 연결 끊기` })
          .catch((e: Error) => console.warn('[worker] MCP 철회 실패', { server: job.serverId, error: e.name }));
      },
    },
    async sweep(deps) {
      await deps.db.delete(mcpFlows).where(lt(mcpFlows.expiresAt, deps.now()));
    },
    async chatTools(deps, ctx) {
      const loaded = await load(settings, deps, ctx.userId);
      if (!loaded) return null;
      // 작업이 없는 서버에는 쓰기 도구를 주지 않는다.
      const entries = loaded.entries.filter((e) => e.read || deps.queues.computerQueue);
      const tainted = ctx.marks?.tainted === true;
      const find = (name: string) => entries.find((e) => e.name === name)!;
      const handsOff = (call: AgentCall) => needsCard(find(call.name), call.input, tainted);
      return {
        tools: toolSet(entries),
        guides: loaded.guides,
        handsOff,
        run: (calls) =>
          Promise.all(
            calls.map(async (call) => {
              if (handsOff(call)) return { call, ok: false, text: '허락이 필요한 호출이라 여기서는 실행하지 않았다. 했다고 말하지 않는다.' };
              const { server, tool, read } = find(call.name);
              const out = await callMcp({ ...deps, fetch }, { userId: ctx.userId, server, tool: tool.name, args: call.input, read });
              return { call, ok: out.ok, text: out.text };
            }),
          ),
      };
    },
    async taskTools(deps, ctx) {
      const loaded = await load(settings, deps, ctx.userId);
      if (!loaded) return null;
      // 자동화가 시작한 일은 읽기만 한다.
      const entries = loaded.entries.filter((e) => e.read || !ctx.outside);
      const find = (name: string) => entries.find((e) => e.name === name)!;
      return {
        tools: toolSet(entries),
        guides: loaded.guides,
        ownsTime: entries.map((e) => e.name),
        async confirm(call) {
          const entry = find(call.name);
          if (!needsCard(entry, call.input, (await taskMarks(deps.db, ctx.taskId)).tainted)) return null;
          return mcpCard(entry, call.input);
        },
        async run(call, _seen, approved) {
          const entry = find(call.name);
          const { server, tool, read } = entry;
          const label = `${server.name}에서 ${tool.name}`;
          // 허락이 필요한 호출은 승인받은 카드 없이는 보내지 않는다.
          if (!approved && needsCard(entry, call.input, (await taskMarks(deps.db, ctx.taskId)).tainted)) return { ok: false, label: `${label} 실행하지 않았어요`, text: '허락 카드 없이는 부르지 않는다. 했다고 말하지 않는다.' };
          // 승인받은 카드와 다른 도구로는 부르지 않는다.
          if (approved && (approved.serverId !== server.id || approved.tool !== tool.name)) return { ok: false, label: `${label} 실행하지 않았어요`, text: '허락받은 도구가 아니라 부르지 않았다.' };
          const out = await callMcp({ ...deps, fetch }, { userId: ctx.userId, server, tool: tool.name, args: call.input, read, ...(approved ? { hash: approved.hash } : {}) });
          if (approved && out.changed) await expireCard(deps, ctx.userId, approved.requestId);
          await markTask(deps.db, ctx.taskId, { ...(await readNow(deps.db)), pcRead: true });
          return { ok: out.ok, label: out.ok ? `${label} 실행했어요` : `${label} 실패했어요`, text: out.text };
        },
      };
    },
  };
}

/** 연결한 서버의 도구와 프롬프트에 실을 줄. 설명은 도구 정의에만 싣고 안내문에는 서버 이름과 상태만 싣는다. */
async function load(settings: McpSettings, deps: FeatureDeps, userId: string): Promise<{ entries: McpEntry[]; guides: string[] } | null> {
  if (settings.servers.length === 0 || !deps.vault) return null;
  const rows = await deps.db.select().from(mcpConnections).where(eq(mcpConnections.userId, userId));
  const connected = settings.servers.flatMap((server) => {
    const row = rows.find((r) => r.serverId === server.id && r.status === 'connected');
    return row ? [{ server, tools: row.tools as McpTool[] }] : [];
  });
  const state = (id: string) => {
    const status = rows.find((r) => r.serverId === id)?.status;
    return status === 'connected' ? '연결됨' : status === 'reconnect' ? '다시 연결해야 함' : '연결 안 됨';
  };
  const guide = `연결할 수 있는 서비스: ${settings.servers.map((s) => `${s.name}(${state(s.id)})`).join(', ')}. 연결이 필요하거나 끊어 달라는 말에는 open_screen 의 connections 를 연다. 여기에 없는 서비스는 못 한다고 말하고 브라우저로 대신하지 않는다.`;
  return { entries: mcpEntries(connected), guides: [guide] };
}

const toolSet = (entries: readonly McpEntry[]): ToolSet =>
  Object.fromEntries(entries.map((e) => [e.name, tool({ description: (e.tool.description ?? '').slice(0, MCP_MAX_DESCRIPTION), inputSchema: jsonSchema(e.tool.inputSchema) })]));

/** 카드는 서비스, 도구, 인자 전체를 보인다. */
function mcpCard({ server, tool }: McpEntry, args: unknown): ToolConfirm {
  const rows = Object.entries((args ?? {}) as Record<string, unknown>).map(([label, value]) => ({ label, value: typeof value === 'string' ? value : JSON.stringify(value) }));
  return {
    emoji: '🔌',
    title: `${server.name}에서 ${tool.name} 실행할까요?`,
    rows: [{ label: '서비스', value: server.name }, { label: '도구', value: tool.name }, ...rows],
    pin: { serverId: server.id, tool: tool.name, hash: toolHash(tool) },
  };
}

/** 목록 파일이 틀렸으면 여기서 던져 worker 가 뜨지 않는다. */
export const mcpSettings = loadMcpSettings(process.env);
export const mcpFeature: WorkerFeature = createMcpFeature(mcpSettings);
