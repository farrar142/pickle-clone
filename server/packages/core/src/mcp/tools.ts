import type { ToolSet } from 'ai';
import { and, eq, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { mcpConnections, mcpDeviceFlows, mcpFlows, mcpUserServers } from '@pickle/db';
import type { ConnectJob } from '@pickle/queues';
import type { VaultRecord } from '@pickle/vault';
import type { FeatureDeps, WorkerFeature } from '../base/feature.js';
import { markTask, readNow, taskMarks } from '../base/marks.js';
import { asksAlways, callMcp, hashOf, mcpEntries, needsCard, toolTitle, type McpEntry } from './calls.js';
import { expireCard, expireDisconnected } from './cards.js';
import { addItem, TASK_ADD_GUIDE } from './chat/add.js';
import { findItem } from './chat/find.js';
import { checkItem } from './chat/check.js';
import { removeItem } from './chat/remove.js';
import { connectedItem, directGuides, mcpCard, stateGuides, toolSet } from './chat/connected.js';
import { secretItem } from './chat/secret.js';
import type { McpChatItem, McpChatItemMaker, McpTurn } from './chat/item.js';
import type { McpTool } from './client.js';
import { releaseRecord } from './connection.js';
import { guardedFetch } from './fetch.js';
import { listedServers } from './listed.js';
import { loadMcpSettings, warnMissingMcpEnv, type McpServerConfig, type McpSettings } from './servers.js';
import { enqueueDevicePoll, runDevicePoll } from './devicePoll.js';
import { mcpLoginTask } from './loginTask.js';
import { probeConnected } from './probe.js';
import { sayConnected, type McpRead } from './say.js';
import { runKeyCheck } from './secretSource.js';
import { findUserServer, hasAddress, isUserServerId, userServerConfig, userServerRows, noConnectTask } from './userServers.js';

export { ADD_MCP_SERVER, FIND_MCP } from './chat/add.js';
export { REQUEST_SERVICE } from './chat/find.js';
export { CHECK_MCP } from './chat/check.js';
export { REMOVE_MCP } from './chat/remove.js';
export { USE_SAVED_KEY } from './chat/secret.js';

/** 연결할 수 있는 서비스와 상태, 연결·끊기 화면 안내. */
const servicesGuides = (services: McpTurn['services'], adds: boolean): string[] =>
  services.length === 0
    ? []
    : [`연결할 수 있는 서비스: ${services.map((s) => `${s.server.name}(${s.state})`).join(', ')}. 연결이 필요하거나 이 서비스를 끊어 달라는 말에는 open_screen 의 connections 를 연다.${adds ? '' : ' 여기에 없는 서비스는 못 한다고 말하고 브라우저로 대신하지 않는다.'}`];

const servicesItem: McpChatItemMaker = ({ services, adds }) => ({ guides: servicesGuides(services, adds) });

/** 글 채팅의 도구 항목. 안내문은 이 차례로 실린다. */
const CHAT_ITEMS: readonly McpChatItemMaker[] = [servicesItem, addItem, findItem, secretItem, checkItem, removeItem, connectedItem];

/** 연결한 MCP 서버의 도구(명세 18 §9, 19 §4). 도구가 없으면 모델에 보이지 않는다. */
export function createMcpFeature(settings: McpSettings): WorkerFeature {
  const fetch = guardedFetch(settings);
  const userFetch = guardedFetch(settings.user);
  const fetchFor = (server: McpServerConfig | undefined) => (server?.user ? userFetch : fetch);
  const guardOf = (server: McpServerConfig) => (server.user ? settings.user : settings);
  return {
    name: 'mcp',
    loginTask: (deps, o) => mcpLoginTask(settings, userFetch, deps, o),
    connectJobs: {
      async mcp_release(deps, job: Extract<ConnectJob, { kind: 'mcp_release' }>) {
        // 철회하는 것이 끊기다. 다시 연결해 옛 토큰을 버릴 때는 카드를 둔다.
        if (job.revoke) await expireDisconnected(deps, job.userId, job.serverId);
        if (!deps.vault) return;
        // 지운 서버는 job 에 실린 주소로 철회한다.
        let server: McpServerConfig | undefined = (await listedServers(deps.db, settings)).find((s) => s.id === job.serverId);
        if (isUserServerId(job.serverId)) {
          const row = job.server ?? (await findUserServer(deps.db, job.userId, job.serverId));
          server = row ? userServerConfig({ id: job.serverId, name: row.name, url: row.url, auth: null }) : undefined;
        }
        await releaseRecord(deps.vault, { userId: job.userId, record: job.record as VaultRecord, server, fetch: fetchFor(server), revoke: job.revoke, context: `${server?.name ?? job.serverId} 연결 끊기`, env: settings.env })
          .catch((e: Error) => console.warn('[worker] MCP 철회 실패', { server: job.serverId, error: e.name }));
      },
      async mcp_probe(deps, job: Extract<ConnectJob, { kind: 'mcp_probe' }>) {
        let server: McpServerConfig | undefined = (await listedServers(deps.db, settings)).find((s) => s.id === job.serverId);
        if (isUserServerId(job.serverId)) {
          const row = await findUserServer(deps.db, job.userId, job.serverId);
          server = row ? userServerConfig(row) : undefined;
        }
        if (server) await probeConnected(deps, { userId: job.userId, server, fetch: fetchFor(server), guard: guardOf(server), env: settings.env });
      },
      async mcp_announce(deps, job: Extract<ConnectJob, { kind: 'mcp_announce' }>) {
        const read: McpRead = (server, tool, args) => callMcp({ ...deps, fetch: fetchFor(server), guard: guardOf(server), env: settings.env }, { userId: job.userId, server, tool: tool.name, args, read: true, ...(server.user ? { hash: hashOf(server, tool) } : {}) });
        await sayConnected(deps, { userId: job.userId, serverId: job.serverId, ...(job.read ? { read } : {}) });
      },
      async mcp_device_poll(deps, job: Extract<ConnectJob, { kind: 'mcp_device_poll' }>) {
        await runDevicePoll(deps, settings, userFetch, job);
      },
      async mcp_key_check(deps, job: Extract<ConnectJob, { kind: 'mcp_key_check' }>) {
        await runKeyCheck(deps, settings, userFetch, job);
      },
    },
    async sweep(deps) {
      await deps.db.delete(mcpFlows).where(lt(mcpFlows.expiresAt, deps.now()));
      // 다음 묻기를 줄에 세우지 못한 승인은 여기서 잇는다. 이미 서 있으면 같은 작업 id 라 더해지지 않는다.
      // 만료한 승인도 지우지 않고 묻는 일에 맡긴다: 거기서 채팅과 카드에 끝을 알린다.
      for (const f of await deps.db.select().from(mcpDeviceFlows)) await enqueueDevicePoll(deps.queues.connect, { userId: f.userId, flowId: f.id, round: f.round }, f.intervalSeconds);
      // 도구를 아직 읽지 않은 연결을 다시 읽는다. 이미 서 있으면 같은 작업 id 라 더해지지 않는다.
      for (const c of await deps.db.select().from(mcpConnections).where(and(isNull(mcpConnections.tools), isNotNull(mcpConnections.keyRecord), eq(mcpConnections.status, 'connected')))) {
        await deps.queues.connect.add('mcp_probe', { kind: 'mcp_probe', userId: c.userId, serverId: c.serverId }, { jobId: `mcp-probe-${(c.keyRecord as VaultRecord).id}` });
      }
      // 연결하지 못하고 버려진 서버 행(흐름이 만료됐다).
      await deps.db.delete(mcpUserServers).where(and(
        lt(mcpUserServers.createdAt, new Date(deps.now().getTime() - 60 * 60_000)),
        sql`not exists (select 1 from ${mcpConnections} where ${mcpConnections.userId} = ${mcpUserServers.userId} and ${mcpConnections.serverId} = ${mcpUserServers.id})`,
        sql`not exists (select 1 from ${mcpDeviceFlows} where ${mcpDeviceFlows.serverId} = ${mcpUserServers.id})`,
        noConnectTask(mcpUserServers.userId, mcpUserServers.id),
      ));
    },
    async chatTools(deps, ctx) {
      // 통화에는 사용자가 더한 서버를 두지 않는다.
      const loaded = await load(settings, deps, ctx.userId, !ctx.call);
      if (!loaded) return null;
      // 작업 컴퓨터가 없으면 허락 카드를 띄울 곳이 없어 카드 없이 쓰는 읽기만 준다.
      const computer = !ctx.noComputer && !!deps.queues.computerQueue;
      const entries = loaded.entries.filter((e) => computer || !asksAlways(e));
      const offers = loaded.adds && hasAddress(ctx.userText, settings.user.allowHosts);
      const turn: McpTurn = { deps, ctx, settings, entries, services: loaded.services, adds: loaded.adds, computer, offers, fetchFor, guardOf };
      const items = (await Promise.all(CHAT_ITEMS.map((make) => make(turn)))).filter((i): i is McpChatItem => i !== null);
      const owner = (name: string) => items.find((i) => i.tools && Object.hasOwn(i.tools, name))!;
      return {
        tools: Object.assign({}, ...items.map((i) => i.tools)) as ToolSet,
        guides: items.flatMap((i) => i.guides ?? []), plain: entries.length === 0,
        handsOff: (call) => owner(call.name).handsOff?.(call) === true,
        run: (calls) => Promise.all(calls.map((call) => owner(call.name).run!(call))),
      };
    },
    async taskTools(deps, ctx) {
      // 자동화가 시작한 일에는 사용자가 더한 서버를 두지 않는다.
      const loaded = await load(settings, deps, ctx.userId, !ctx.outside);
      if (!loaded) return null;
      // 자동화가 시작한 일은 읽기만 한다.
      const entries = loaded.entries.filter((e) => e.read || !ctx.outside);
      const results = new Map<string, string[]>();
      const find = (name: string) => entries.find((e) => e.name === name)!;
      const needs = async (entry: McpEntry, args: unknown) => needsCard(entry, args, (await taskMarks(deps.db, ctx.taskId)).tainted, results.get(entry.server.id));
      return {
        tools: toolSet(entries),
        guides: [...servicesGuides(loaded.services, loaded.adds), ...(loaded.adds ? [TASK_ADD_GUIDE] : []), ...stateGuides(loaded.services), ...directGuides(entries)], plain: entries.length === 0,
        ownsTime: entries.map((e) => e.name),
        async confirm(call) {
          const entry = find(call.name);
          if (!(await needs(entry, call.input))) return null;
          return mcpCard(entry, call.input);
        },
        async run(call, _seen, approved) {
          const entry = find(call.name);
          const { server, tool, read } = entry;
          const label = `${server.name}에서 ${toolTitle(tool)}`;
          // 허락이 필요한 호출은 승인받은 카드 없이는 보내지 않는다.
          if (!approved && (await needs(entry, call.input))) return { ok: false, label: `${label} 실행하지 않았어요`, text: '허락 카드 없이는 부르지 않는다. 했다고 말하지 않는다.' };
          // 승인받은 카드와 다른 도구로는 부르지 않는다.
          if (approved && (approved.serverId !== server.id || approved.tool !== tool.name)) return { ok: false, label: `${label} 실행하지 않았어요`, text: '허락받은 도구가 아니라 부르지 않았다.' };
          const hash = approved?.hash ?? (server.user ? hashOf(server, tool) : undefined);
          const out = await callMcp({ ...deps, fetch: fetchFor(server), guard: guardOf(server), env: settings.env }, { userId: ctx.userId, server, tool: tool.name, args: call.input, read, ...(hash ? { hash } : {}) });
          if (approved && out.changed) await expireCard(deps, ctx.userId, approved.requestId);
          if (out.ok) results.set(server.id, [...(results.get(server.id) ?? []), out.text]);
          await markTask(deps.db, ctx.taskId, { ...(await readNow(deps.db)), pcRead: true });
          return { ok: out.ok, label: out.ok ? `${label} 실행했어요` : `${label} 실패했어요`, text: out.text };
        },
      };
    },
  };
}

/** 연결한 서버의 도구와 서비스 상태. 설명은 도구 정의에만 싣고 안내문에는 서버 이름과 상태만 싣는다. */
async function load(settings: McpSettings, deps: FeatureDeps, userId: string, mine: boolean): Promise<{ entries: McpEntry[]; services: McpTurn['services']; adds: boolean } | null> {
  if (!deps.vault) return null;
  const adds = mine && settings.user.enabled;
  const added = adds ? await userServerRows(deps.db, userId) : [];
  const operator = await listedServers(deps.db, settings);
  if (operator.length === 0 && !adds) return null;
  const rows = await deps.db.select().from(mcpConnections).where(eq(mcpConnections.userId, userId)).orderBy(mcpConnections.createdAt);
  const mineServers = added.filter((r) => rows.some((c) => c.serverId === r.id));
  const listed = [...operator.map((server) => ({ server, askReads: false })), ...mineServers.map((r) => ({ server: userServerConfig(r), askReads: r.askReads }))];
  const order = (id: string) => rows.findIndex((r) => r.serverId === id);
  // 도구 한도는 운영자 서버가 먼저고 그다음 연결한 순서다.
  listed.sort((a, b) => Number(!!a.server.user) - Number(!!b.server.user) || (a.server.user ? order(a.server.id) - order(b.server.id) : 0));
  const connected = listed.flatMap(({ server, askReads }) => {
    const row = rows.find((r) => r.serverId === server.id && r.status === 'connected');
    return row ? [{ server, tools: (row.tools ?? []) as McpTool[], askReads }] : [];
  });
  const state = (id: string) => {
    const status = rows.find((r) => r.serverId === id)?.status;
    return status === 'connected' ? '연결됨' : status === 'reconnect' ? '다시 연결해야 함' : '연결 안 됨';
  };
  return { entries: mcpEntries(connected), services: listed.map(({ server }) => ({ server, state: state(server.id) })), adds };
}

/** 목록 파일이 틀렸으면 여기서 던져 worker 가 뜨지 않는다. */
export const mcpSettings = loadMcpSettings(process.env);
warnMissingMcpEnv(mcpSettings);
export const mcpFeature: WorkerFeature = createMcpFeature(mcpSettings);
