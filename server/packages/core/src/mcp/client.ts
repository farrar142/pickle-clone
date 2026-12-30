// Streamable HTTP 의 MCP 접속 하나(명세 18 §9). 로컬(stdio) 서버는 받지 않는다.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { MCP_TIMEOUT_MS } from './fetch.js';
import type { McpServerConfig } from './servers.js';

export type McpFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

/** 연결 행에 담는 도구 하나(서버가 알린 그대로). */
export interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  annotations?: { title?: string; readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
  /** 한도에 걸려 뺀 도구. 수를 세는 데만 쓴다. */
  skipped?: true;
}

const MAX_TOOLS = 200;

/** `initialize` 를 하고 [fn] 을 돌린 뒤 닫는다. */
export async function withMcpClient<T>(server: McpServerConfig, token: string, fetch: McpFetch, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: 'pickle', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(server.url), { fetch, requestInit: { headers: token ? { authorization: `Bearer ${token}` } : {} } });
  try {
    await client.connect(transport, { timeout: MCP_TIMEOUT_MS });
    return await fn(client);
  } finally {
    await client.close().catch(() => {});
  }
}

export async function listTools(client: Client): Promise<McpTool[]> {
  const tools: McpTool[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : {}, { timeout: MCP_TIMEOUT_MS });
    for (const t of page.tools) {
      tools.push({ name: t.name, ...(t.title ? { title: t.title } : {}), ...(t.description ? { description: t.description } : {}), inputSchema: t.inputSchema, ...(t.annotations ? { annotations: t.annotations } : {}) });
    }
    cursor = page.nextCursor;
  } while (cursor && tools.length < MAX_TOOLS);
  return tools.slice(0, MAX_TOOLS);
}

/** 사용자가 더한 서버의 목록 한도(명세 19 §4). */
const USER_PAGES = 10;
const USER_LIST_MS = 60_000;
const USER_SCHEMA_BYTES = 8 * 1024;
const USER_SCHEMAS_BYTES = 64 * 1024;

/** 페이지·시간·입력 모양의 크기를 묶은 [listTools]. 넘는 도구는 `skipped` 로 남긴다. */
export async function listUserTools(client: Client): Promise<McpTool[]> {
  const tools: McpTool[] = [];
  const until = Date.now() + USER_LIST_MS;
  let total = 0;
  let cursor: string | undefined;
  for (let page = 0; page < USER_PAGES && tools.length < MAX_TOOLS; page += 1) {
    const left = until - Date.now();
    if (left <= 0) break;
    // SDK 는 `type: object` 가 아닌 도구가 하나라도 있으면 페이지를 통째로 버려 모양을 직접 본다.
    const got = (await client.request({ method: 'tools/list', params: cursor ? { cursor } : {} }, ResultSchema, { timeout: Math.min(left, MCP_TIMEOUT_MS) })) as { tools?: unknown; nextCursor?: unknown };
    if (!Array.isArray(got.tools)) throw new Error('mcp: tools/list');
    for (const t of got.tools as Array<Partial<McpTool> | null>) {
      if (tools.length >= MAX_TOOLS) break;
      if (typeof t?.name !== 'string') continue;
      const size = Buffer.byteLength(JSON.stringify(t.inputSchema ?? null));
      const bytes = Buffer.byteLength(JSON.stringify(t));
      if (t.inputSchema?.type !== 'object' || size > USER_SCHEMA_BYTES || total + bytes > USER_SCHEMAS_BYTES) {
        tools.push({ name: t.name.slice(0, 100), inputSchema: {}, skipped: true });
        continue;
      }
      total += bytes;
      tools.push({ name: t.name, ...(typeof t.title === 'string' ? { title: t.title } : {}), ...(typeof t.description === 'string' ? { description: t.description } : {}), inputSchema: t.inputSchema, ...(t.annotations && typeof t.annotations === 'object' ? { annotations: t.annotations } : {}) });
    }
    cursor = typeof got.nextCursor === 'string' ? got.nextCursor : undefined;
    if (!cursor) break;
  }
  return tools;
}
