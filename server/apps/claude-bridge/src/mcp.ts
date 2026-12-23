import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BridgeTool } from './request.js';

/**
 * 호출자의 도구 목록을 `claude` 에게만 보이는 MCP 서버(루프백 전용).
 * `tools/call` 에는 답하지 않는다: 도구는 호출자가 돌리고, 프로세스는 `tool_use` 를 받는 대로 죽는다.
 */
export interface ToolServer {
  /** 요청 하나의 도구 목록을 올린다. `close` 로 내린다. */
  open(tools: BridgeTool[]): { url: string; close(): void };
  close(): Promise<void>;
}

export async function startToolServer(): Promise<ToolServer> {
  const sessions = new Map<string, BridgeTool[]>();
  const server = createServer((req, res) => void handle(req, res).catch(() => res.destroy()));

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const tools = sessions.get((req.url ?? '').slice(1));
    if (!tools || req.method !== 'POST') return void res.writeHead(tools ? 405 : 404).end();
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const m = JSON.parse(Buffer.concat(chunks).toString()) as { id?: unknown; method?: string; params?: { protocolVersion?: string } };
    if (m.id === undefined) return void res.writeHead(202).end();
    if (m.method === 'tools/call') return;
    const reply =
      m.method === 'initialize'
        ? { result: { protocolVersion: m.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'pickle', version: '1' } } }
        : m.method === 'tools/list'
          ? { result: { tools } }
          : m.method === 'ping'
            ? { result: {} }
            : { error: { code: -32601, message: 'Method not found' } };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, ...reply }));
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    open(tools) {
      const id = randomUUID();
      sessions.set(id, tools);
      return { url: `http://127.0.0.1:${port}/${id}`, close: () => void sessions.delete(id) };
    },
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
