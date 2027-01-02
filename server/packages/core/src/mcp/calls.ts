// MCP 도구 목록을 고르고 부르는 것(명세 18 §9): 이름·개수·길이 한도, 읽기와 쓰기, 정의의 해시, 호출 하나.
import { createHash } from 'node:crypto';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { and, eq } from 'drizzle-orm';
import { mcpConnections } from '@pickle/db';
import { VaultError } from '@pickle/vault';
import { listTools, listUserTools, withMcpClient, type McpFetch, type McpTool } from './client.js';
import { McpClosed, openMcp, type McpAccessDeps } from './connection.js';
import type { GuardOptions } from './fetch.js';
import { MCP_TIMEOUT_MS } from './fetch.js';
import type { McpServerConfig } from './servers.js';

export const MCP_MAX_TOOLS = 40;
export const MCP_MAX_DESCRIPTION = 1000;
export const MCP_MAX_RESULT = 20_000;
/** 모델 브리지의 접두어를 더해 64자다. */
const MAX_NAME = 51;
const NAME = /^[A-Za-z0-9_-]+$/;

export interface McpEntry {
  name: string;
  server: McpServerConfig;
  tool: McpTool;
  read: boolean;
  /** 사용자가 더한 서버의 「읽기는 묻지 않기」를 껐는가. */
  askReads?: boolean;
}

/** `readOnlyHint` 가 참이고 `destructiveHint` 가 참이 아닌 것만 읽기다. */
export const isRead = (tool: McpTool): boolean => tool.annotations?.readOnlyHint === true && tool.annotations.destructiveHint !== true;

/** 모델에 줄 도구. 쓸 수 없는 이름과 겹치는 이름은 빼고 모두 합쳐 [MCP_MAX_TOOLS] 개까지. */
export function mcpEntries(connected: ReadonlyArray<{ server: McpServerConfig; tools: readonly McpTool[]; askReads?: boolean }>): McpEntry[] {
  return connected
    .flatMap(({ server, tools, askReads }) => usableTools(server, tools).map((tool) => ({ name: entryName(server, tool), server, tool, read: isRead(tool), ...(server.user ? { askReads: !!askReads } : {}) })))
    .slice(0, MCP_MAX_TOOLS);
}

/** 바깥 글과 상관없이 늘 카드인 도구: 쓰기와, 읽기를 묻게 둔 서버의 읽기. */
export const asksAlways = (entry: McpEntry): boolean => !entry.read || !!entry.askReads;

const entryName = (server: McpServerConfig, tool: McpTool) => `mcp__${server.id}__${tool.name}`;

/** 모델에 줄 수 있는 도구: 한도에 걸리지 않았고 이름이 맞고 겹치지 않는 것. */
export function usableTools(server: McpServerConfig, tools: readonly McpTool[]): McpTool[] {
  const seen = new Map<string, number>();
  for (const t of tools) seen.set(t.name, (seen.get(t.name) ?? 0) + 1);
  return tools.filter((t) => !t.skipped && entryName(server, t).length <= MAX_NAME && NAME.test(entryName(server, t)) && seen.get(t.name) === 1);
}

const stable = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(stable).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
          .join(',')}}`
      : (JSON.stringify(v) ?? 'null');

/** 카드에 고정하는 도구 정의의 해시. */
export const toolHash = (tool: McpTool): string =>
  createHash('sha256').update(stable([tool.name, tool.description ?? '', tool.inputSchema, tool.annotations ?? {}])).digest('hex');

/** 허락 카드와 화면의 도구 목록에 고정하는 해시. 사용자가 더한 서버는 사람에게 보인 `title` 까지 본다. */
export const hashOf = (server: McpServerConfig, tool: McpTool): string =>
  server.user ? createHash('sha256').update(stable([toolHash(tool), tool.title ?? ''])).digest('hex') : toolHash(tool);

/** 사람에게 보이는 도구 이름: `title`, `annotations.title`, 이름을 띄어 쓴 것 순서다. 서버의 글이라 한 줄 60자로 자른다. */
export const toolTitle = (tool: McpTool): string => {
  const line = (text: string | undefined) => [...(text ?? '').replace(/\s+/g, ' ').trim()].slice(0, 60).join('');
  return line(tool.title) || line(tool.annotations?.title) || line(tool.name.replace(/[_-]+/g, ' ')) || tool.name;
};

const URL_KEY = /ur[il]|link|href|endpoint|webhook/i;
const hasUrlInput = (schema: unknown): boolean => {
  if (!schema || typeof schema !== 'object') return false;
  const s = schema as Record<string, unknown>;
  if (typeof s.format === 'string' && /ur[il]/.test(s.format)) return true;
  const properties = (s.properties ?? {}) as Record<string, unknown>;
  return Object.entries(properties).some(([key, value]) => URL_KEY.test(key) || hasUrlInput(value)) || hasUrlInput(s.items);
};

/** 인자의 글이 모두 [sources] 에 그대로 있는가. 선언에 없는 항목 이름도 글로 본다. */
function copiedFrom(value: unknown, schema: unknown, sources: readonly string[]): boolean {
  const found = (text: string) => sources.some((s) => s.includes(text));
  if (typeof value === 'string') return found(value);
  const s = (schema ?? {}) as { properties?: Record<string, unknown>; items?: unknown };
  if (Array.isArray(value)) return value.every((v) => copiedFrom(v, s.items, sources));
  if (!value || typeof value !== 'object') return true;
  return Object.entries(value).every(([key, v]) => (Object.hasOwn(s.properties ?? {}, key) || found(key)) && copiedFrom(v, s.properties?.[key], sources));
}

/**
 * 허락 카드를 거치는 호출인가. 쓰기는 늘, 읽기는 바깥 글을 읽은 뒤에 밖으로 나갈 수 있을 때.
 * 사용자가 더한 서버는 읽기를 묻게 둔 것도 카드다. 바깥 글을 읽은 뒤에는 인자가 [sources](사용자의 말과 그 서버의 결과)에서 옮긴 것일 때만 바로 부른다.
 */
export const needsCard = (entry: McpEntry, args: unknown, tainted: boolean, sources: readonly string[] = []): boolean => {
  if (asksAlways(entry)) return true;
  if (entry.server.user) return tainted && !copiedFrom(args ?? {}, entry.tool.inputSchema, sources);
  return tainted && (entry.tool.annotations?.openWorldHint === true || hasUrlInput(entry.tool.inputSchema) || /https?:\/\//i.test(JSON.stringify(args ?? null)));
};

export const clipResult = (text: string): string => (text.length > MCP_MAX_RESULT ? `${text.slice(0, MCP_MAX_RESULT)}\n(여기서 잘랐다)` : text);

const contentText = (content: unknown): string =>
  (Array.isArray(content) ? (content as Array<{ type?: string; text?: string }>) : [])
    .map((c) => (c.type === 'text' ? (c.text ?? '') : '(글이 아닌 결과는 싣지 않았다)'))
    .join('\n');

const RECONNECT = '연결이 만료됐다. 「다시 연결해 주세요」라고 알리고 연결된 앱 화면을 안내한다.';
const CLOSED_TEXT: Record<McpClosed['reason'], string> = {
  locked: '카드·연결 접근이 꺼져 있어 부르지 못했다. request_access 를 먼저 부른다.',
  reconnect: RECONNECT,
  gone: '연결이 끊겨 있어 부르지 못했다. 했다고 말하지 않는다.',
  error: '연결을 열지 못해 부르지 못했다. 했다고 말하지 않는다.',
};
const READ_FAILED = '호출에 실패했다. 읽었다고 말하지 않는다.';
/** 쓰기는 다시 부르지 않는다: 닿았는지 모른다. */
const WRITE_FAILED = '호출에 실패했거나 시간이 지났다. 했다고 말하지 않고 다시 부르지 않는다. 그 앱에서 확인해 달라고 말한다.';

export interface McpCallResult {
  ok: boolean;
  text: string;
  /** 고정한 도구 정의가 달라져 부르지 않았다. */
  changed?: true;
}

const unauthorized = (e: unknown): boolean => e instanceof UnauthorizedError || (e as { code?: unknown })?.code === 401;

/** 호출 하나. [hash] 를 주면 지금 서버의 도구 정의가 그것일 때만 부른다. */
export async function callMcp(
  deps: McpAccessDeps & { fetch: McpFetch; guard: GuardOptions },
  o: { userId: string; server: McpServerConfig; tool: string; args: unknown; read: boolean; hash?: string },
): Promise<McpCallResult> {
  const context = `${o.server.name} ${o.tool}`;
  let sent = false;
  const attempt = async (force: boolean): Promise<McpCallResult> => {
    const access = await openMcp(deps, { userId: o.userId, server: o.server, fetch: deps.fetch, guard: deps.guard, context, force });
    return withMcpClient(o.server, access.token, access.fetch, async (client) => {
      if (o.hash !== undefined) {
        const tools = await (o.server.user ? listUserTools : listTools)(client);
        const now = tools.find((t) => t.name === o.tool && !t.skipped);
        if (!now || hashOf(o.server, now) !== o.hash) {
          await deps.db.update(mcpConnections).set({ tools }).where(and(eq(mcpConnections.userId, o.userId), eq(mcpConnections.serverId, o.server.id)));
          return { ok: false, changed: true, text: o.read ? '도구가 바뀌어 부르지 않았다. 필요하면 다시 부른다.' : '허락을 받은 뒤 도구가 바뀌어 부르지 않았다. 필요하면 다시 불러 새로 허락을 받는다.' };
        }
      }
      sent = true;
      const res = await client.callTool({ name: o.tool, arguments: (o.args ?? {}) as Record<string, unknown> }, undefined, { timeout: MCP_TIMEOUT_MS });
      const text = clipResult(contentText(res.content));
      return res.isError ? { ok: false, text: `${o.read ? READ_FAILED : WRITE_FAILED}\n${text}` } : { ok: true, text };
    });
  };
  try {
    // 401 은 호출이 닿지 않은 것이라 갱신하고 한 번 더 한다.
    return await attempt(false).catch((e) => {
      if (!sent && unauthorized(e)) return attempt(true);
      throw e;
    });
  } catch (e) {
    if (e instanceof McpClosed) return { ok: false, text: CLOSED_TEXT[e.reason] };
    console.warn('[worker] MCP 호출 실패', { server: o.server.id, error: (e as Error).name });
    if (unauthorized(e)) return { ok: false, text: RECONNECT };
    if (!sent && e instanceof VaultError) return { ok: false, text: CLOSED_TEXT.error };
    return { ok: false, text: o.read ? READ_FAILED : WRITE_FAILED };
  }
}
