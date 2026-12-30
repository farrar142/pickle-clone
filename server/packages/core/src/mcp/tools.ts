import { lt } from 'drizzle-orm';
import { mcpFlows } from '@pickle/db';
import type { ConnectJob } from '@pickle/queues';
import type { VaultRecord } from '@pickle/vault';
import type { WorkerFeature } from '../base/feature.js';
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
        if (!deps.vault) return;
        const server = settings.servers.find((s) => s.id === job.serverId);
        await releaseRecord(deps.vault, { userId: job.userId, record: job.record as VaultRecord, server, fetch, revoke: job.revoke, context: `${server?.name ?? job.serverId} 연결 끊기` })
          .catch((e: Error) => console.warn('[worker] MCP 철회 실패', { server: job.serverId, error: e.name }));
      },
    },
    async sweep(deps) {
      await deps.db.delete(mcpFlows).where(lt(mcpFlows.expiresAt, deps.now()));
    },
    chatTools: async () => null,
    taskTools: async () => null,
  };
}

/** 목록 파일이 틀렸으면 여기서 던져 worker 가 뜨지 않는다. */
export const mcpSettings = loadMcpSettings(process.env);
export const mcpFeature: WorkerFeature = createMcpFeature(mcpSettings);
