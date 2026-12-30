// Streamable HTTP 의 MCP 접속 하나(명세 18 §9). 로컬(stdio) 서버는 받지 않는다.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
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
}

const MAX_TOOLS = 200;

/** `initialize` 를 하고 [fn] 을 돌린 뒤 닫는다. */
export async function withMcpClient<T>(server: McpServerConfig, token: string, fetch: McpFetch, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: 'pickle', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(server.url), { fetch, requestInit: { headers: { authorization: `Bearer ${token}` } } });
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
