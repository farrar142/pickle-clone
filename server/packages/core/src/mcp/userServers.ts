// 사용자가 더한 MCP 서버(명세 19 §4): 주소와 이름의 규칙, 행 읽기와 지우기. 모든 조회는 그 사용자 것만 본다.
import { randomInt } from 'node:crypto';
import { and, asc, eq, inArray, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { mcpClients, mcpConnections, mcpDeviceFlows, mcpFlows, mcpUserServers, tasks, type DbExecutor } from '@pickle/db';
import { ACTIVE_STATUSES, bumpShareVersion } from '@pickle/events';
import type { VaultRecord } from '@pickle/vault';
import type { McpServerConfig } from './servers.js';

const MAX_NAME = 40;

export type McpUserServerRow = typeof mcpUserServers.$inferSelect;

export const isUserServerId = (id: string): boolean => id.startsWith('u-');

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
export const newUserServerId = (): string => `u-${Array.from({ length: 8 }, () => ID_CHARS[randomInt(ID_CHARS.length)]).join('')}`;

export const userServerConfig = (row: Pick<McpUserServerRow, 'id' | 'name' | 'url' | 'auth'>): McpServerConfig => ({ id: row.id, name: row.name, url: row.url, auth: row.auth ?? 'oauth', user: true });

export const userServerRows = (db: DbExecutor, userId: string): Promise<McpUserServerRow[]> =>
  db.select().from(mcpUserServers).where(eq(mcpUserServers.userId, userId)).orderBy(asc(mcpUserServers.createdAt), asc(mcpUserServers.id));

export async function findUserServer(db: DbExecutor, userId: string, id: string): Promise<McpUserServerRow | null> {
  const [row] = await db.select().from(mcpUserServers).where(and(eq(mcpUserServers.userId, userId), eq(mcpUserServers.id, id)));
  return row ?? null;
}

/** 이 서버의 끝나지 않은 연결 작업이 없다. 있는 동안은 서버 행을 지우지 않는다(명세 23 §6). */
export const noConnectTask = (userId: SQLWrapper | string, serverId: SQLWrapper | string): SQL =>
  sql`not exists (select 1 from ${tasks} where ${tasks.mcpServerId} = ${serverId} and ${tasks.userId} = ${userId} and ${inArray(tasks.status, [...ACTIVE_STATUSES])})`;

/** 한 번도 연결하지 못한 서버의 행을 지운다(실패·만료·취소). 연결했던 서버는 둔다. */
export async function dropUnconnected(db: DbExecutor, userId: string, serverId: string): Promise<void> {
  await db
    .delete(mcpUserServers)
    .where(and(eq(mcpUserServers.userId, userId), eq(mcpUserServers.id, serverId), sql`not exists (select 1 from ${mcpConnections} where ${mcpConnections.userId} = ${userId} and ${mcpConnections.serverId} = ${serverId})`, noConnectTask(userId, serverId)));
}

/**
 * 연결 하나를 지운다. 승인을 기다리는 흐름을 먼저 지워, 그 뒤에 토큰이 저장되지 않게 한다.
 * 사용자가 더한 서버는 서버 행과 등록 값까지 지운다. 부르는 쪽이 `record` 를 버리고 철회한다.
 */
export async function removeConnection(db: DbExecutor, userId: string, serverId: string): Promise<{ found: boolean; record: VaultRecord | null; server: McpUserServerRow | null }> {
  return db.transaction(async (tx) => {
    await tx.delete(mcpDeviceFlows).where(and(eq(mcpDeviceFlows.userId, userId), eq(mcpDeviceFlows.serverId, serverId)));
    await tx.delete(mcpFlows).where(and(eq(mcpFlows.userId, userId), eq(mcpFlows.serverId, serverId)));
    const [connection] = await tx.delete(mcpConnections).where(and(eq(mcpConnections.userId, userId), eq(mcpConnections.serverId, serverId))).returning();
    // 말해도 되던 연결이 끊기면 보내려던 답을 지금 규칙으로 다시 본다.
    if (connection?.peerShare === 'by_level') await bumpShareVersion(tx, userId);
    const [server] = await tx.delete(mcpUserServers).where(and(eq(mcpUserServers.userId, userId), eq(mcpUserServers.id, serverId))).returning();
    if (server) await tx.delete(mcpClients).where(eq(mcpClients.serverId, serverId));
    return { found: !!connection || !!server, record: (connection?.keyRecord as VaultRecord | null | undefined) ?? null, server: server ?? null };
  });
}

/** 주소에 쓰는 ASCII 글자가 이어진 덩어리. */
const CHUNKS = /[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g;
/** 주소에 비밀을 담는 항목 이름. 토큰은 입력 칸으로 받는다. */
const SECRET_KEY = /token|key|secret|auth|password/i;

const normalize = (text: string): URL | null => {
  const bare = text.trim().replace(/^[('"]+/, '').replace(/[.,)'"]+$/, '');
  return URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(bare) ? bare : `https://${bare}`);
};

export type AddressRefusal = 'invalid' | 'scheme' | 'userinfo' | 'secret' | 'not_said';

const addressed = (url: URL, allowHosts: ReadonlySet<string>): boolean =>
  url.hostname.includes('.') || url.hostname.startsWith('[') || allowHosts.has(url.hostname);

const chunkURLs = (said: string) => (said.match(CHUNKS) ?? []).map(normalize).filter((u): u is URL => u !== null);

/** 주소 밖의 글이 이보다 길면 옮겨 온 글일 수 있다(명세 23 §2, 우리 값). */
const MAX_AROUND = 100;

/** 옮겨 온 글일 수 있는 말: 여러 줄, 주소 둘 이상, 주소 밖의 글이 긺. 그런 말의 주소로는 누르기 전에 접속하지 않는다. */
export function maybePasted(said: string, allowHosts: ReadonlySet<string>): boolean {
  const text = said.trim();
  if (/[\r\n]/.test(text)) return true;
  const chunks = (text.match(CHUNKS) ?? []).filter((c) => {
    const url = normalize(c);
    return !!url && addressed(url, allowHosts);
  });
  const around = chunks.reduce((rest, c) => rest.replace(c, ''), text).trim();
  return chunks.length > 1 || [...around].length > MAX_AROUND;
}

/** 말에 주소로 읽히는 것이 있는가. */
export const hasAddress = (said: string, allowHosts: ReadonlySet<string>): boolean => chunkURLs(said).some((u) => addressed(u, allowHosts));

/** 도구가 낸 주소가 [said](이번 사용자 말)에 통째로 있고 받을 수 있는 모양인가. */
export function spokenAddress(said: string, asked: string, allowHosts: ReadonlySet<string>): { url: URL } | { refused: AddressRefusal } {
  const url = normalize(asked);
  if (!url || !addressed(url, allowHosts)) return { refused: 'invalid' };
  // 말에 없는 주소의 모양(http 등)은 사용자에게 말할 까닭이 아니라 먼저 가른다.
  if (!chunkURLs(said).some((u) => u.href === url.href)) return { refused: 'not_said' };
  const refused = refusedAddress(url, allowHosts);
  return refused ? { refused } : { url };
}

/** 주소를 받을 수 없는 모양. 말한 주소와 찾은 주소가 같이 쓴다. */
export function refusedAddress(url: URL, allowHosts: ReadonlySet<string>): Exclude<AddressRefusal, 'invalid' | 'not_said'> | null {
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && allowHosts.has(url.hostname))) return 'scheme';
  if (url.username || url.password || url.hash) return 'userinfo';
  if ([...url.searchParams.keys()].some((k) => SECRET_KEY.test(k))) return 'secret';
  return null;
}

/** 사용자의 말에 있는 이름만 쓰고 없으면 호스트다. 이미 있는 서비스 이름과 같으면 호스트를 붙인다. */
export function userServerName(said: string, asked: string | undefined, host: string, taken: readonly string[]): string {
  const name = asked?.trim() ?? '';
  const ok = name !== '' && [...name].length <= MAX_NAME && !/[\r\n]/.test(name) && said.includes(name);
  const picked = ok ? name : [...host].slice(0, MAX_NAME).join('');
  return taken.some((t) => t.toLowerCase() === picked.toLowerCase()) ? `${picked} (${host})` : picked;
}
