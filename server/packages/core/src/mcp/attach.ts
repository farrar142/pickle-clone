// 사용자가 더한 서버에 붙는 절차(명세 19 §4). 「연결」을 누른 api 와 바로 확인하는 worker 가 함께 부른다.
import { and, eq } from 'drizzle-orm';
import { mcpClients, mcpConnections, mcpDeviceFlows, pendingActions, type Db } from '@pickle/db';
import { publishEnvelope, type Envelope } from '@pickle/events';
import type { Redis } from 'ioredis';
import { VaultError, type SecretVault, type VaultRecord } from '@pickle/vault';
import type { FeatureDeps } from '../base/feature.js';
import { closeMcpCardsTx, patchMcpCardTx, type McpAddPayload } from './addCard.js';
import type { McpFetch, McpTool } from './client.js';
import { announceMcp, enqueueDevicePoll, mcpChanged, type DeviceFlowOAuth } from './devicePoll.js';
import { clientFor, type McpClientInfo, type McpSecret } from './oauth.js';
import { deviceText, sayMcp } from './say.js';
import type { McpServerConfig, McpSettings } from './servers.js';
import { authorizeDevice, discoverUser, McpUserError, otherHost, probe, saveUserConnection, type McpKeyReason, type McpUserErrorCode, type UserDiscovery } from './userConnect.js';
import { dropUnconnected, removeConnection, userServerConfig, type McpUserServerRow } from './userServers.js';

export interface McpAttachDeps {
  db: Db;
  redis: Redis;
  now: () => Date;
  vault: SecretVault;
  queue: Parameters<typeof enqueueDevicePoll>[0];
  settings: McpSettings;
  /** `settings.user` 의 주소 검사를 쓰는 fetch. */
  fetch: McpFetch;
  redirectUri: string;
  /** 로그에는 서버 id 와 실패의 종류만 남긴다(주소·토큰·응답 본문은 싣지 않는다). */
  warn(server: McpServerConfig, step: string, e: unknown): void;
}

/** 붙는 사람. `actionId` 는 누른 카드다. 없으면 그 서버의 열린 카드를 모두 닫는다. */
export interface McpAttachWho {
  userId: string;
  keyId: string;
  actionId?: string;
  /** 채팅에서 시작했다. 카드를 눌렀거나 카드를 닫은 연결도 그렇게 본다. */
  chat?: boolean;
  /** 동의를 허락한 직후다. 연결됐다는 말과 함께 읽기 하나를 보인다. */
  read?: boolean;
  /** 저장한 비밀 정보로 연결한다(명세 23 §5). 그 항목의 id 다. */
  sourceItemId?: string;
}
export type McpAttachTarget = McpAttachWho & { row: McpUserServerRow };

/** `access_off`: 접근이 꺼져 토큰을 봉하지 못했다. `gone`: 그 사이 서버를 지웠다. `secret_gone`: 그 사이 고른 비밀 정보를 지웠다. */
export type McpAttachFailure = McpUserErrorCode | 'access_off' | 'gone' | 'secret_gone';

export class McpAttachError extends Error {
  constructor(readonly code: 'access_off' | 'gone' | 'secret_gone') {
    super(code);
    this.name = 'McpAttachError';
  }
}

/** 사용자에게 말할 수 있는 실패의 코드. 모르는 실패면 null. */
export function mcpFailure(e: unknown): McpAttachFailure | null {
  return e instanceof McpUserError || e instanceof McpAttachError ? e.code : null;
}

/** 실패하면 한 번도 연결하지 못한 서버 행을 지우고 다시 던진다. */
export async function attemptMcp<T>(db: Db, userId: string, serverId: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    await dropUnconnected(db, userId, serverId);
    throw e;
  }
}

/** worker(채팅·작업)가 쓰는 [McpAttachDeps]. [fetch] 는 사용자가 더한 서버의 것이다. */
export const featureAttachDeps = (deps: FeatureDeps, settings: McpSettings, fetch: McpFetch): McpAttachDeps => ({
  db: deps.db,
  redis: deps.redis,
  now: deps.now,
  vault: deps.vault!,
  queue: deps.queues.connect,
  settings,
  fetch,
  redirectUri: `${settings.env.PUBLIC_BASE_URL || 'https://self.invalid'}/v1/mcp/callback`,
  warn: (server, step, e) => console.warn('[worker] MCP 연결 실패', { server: server.id, step, error: (e as Error).name }),
});

/** 옛 토큰 기록을 버리는 일을 줄에 세운다. */
export async function releaseMcp(queue: McpAttachDeps['queue'], o: { userId: string; serverId: string; record: VaultRecord; revoke: boolean; server?: { url: string; name: string } }): Promise<void> {
  await queue.add('mcp_release', { kind: 'mcp_release', ...o }, { jobId: `mcp-release-${o.record.id}` });
}

/** 끊는다: 연결과 더한 서버를 지우고, 토큰 철회를 줄에 세우고, 그 서버의 카드를 닫는다. 끊을 것이 없으면 false. */
export async function detachMcp(d: Pick<McpAttachDeps, 'db' | 'redis' | 'queue'>, userId: string, serverId: string): Promise<boolean> {
  const { found, record, server } = await removeConnection(d.db, userId, serverId);
  if (record) await releaseMcp(d.queue, { userId, serverId, record, revoke: true, ...(server ? { server: { url: server.url, name: server.name } } : {}) });
  if (server) {
    for (const env of await d.db.transaction((tx) => closeMcpCardsTx(tx, userId, serverId, '연결을 끊었어요'))) await publishEnvelope(d.redis, userId, env);
    await mcpChanged(d, userId);
  }
  return found;
}

/** 토큰을 봉해 연결을 저장한다. */
async function keep(d: McpAttachDeps, t: McpAttachWho, server: McpServerConfig, secret: McpSecret, tools: McpTool[]): Promise<void> {
  let saved;
  try {
    saved = await saveUserConnection(d.db, d.vault, { userId: t.userId, keyId: t.keyId, server, secret, tools, ...(t.sourceItemId ? { sourceItemId: t.sourceItemId } : {}) });
  } catch (e) {
    if (e instanceof VaultError && e.code === 'delegation_absent') throw new McpAttachError('access_off');
    throw e;
  }
  if ('dropped' in saved) {
    await releaseMcp(d.queue, { userId: t.userId, serverId: server.id, record: saved.dropped, revoke: false });
    throw new McpAttachError(saved.sourceGone ? 'secret_gone' : 'gone');
  }
  if (saved.replaced) await releaseMcp(d.queue, { userId: t.userId, serverId: server.id, record: saved.replaced, revoke: false });
}

/** 이 서버의 카드를 닫고 알린다. 아직 누르지 않은 같은 주소의 카드도 닫는다. 닫을 카드가 있었는지 돌려준다. */
async function closeCards(d: McpAttachDeps, { userId, actionId }: McpAttachWho, { id: serverId, url }: McpServerConfig): Promise<boolean> {
  const open = actionId
    ? [actionId]
    : (await d.db.select({ id: pendingActions.id, payload: pendingActions.payload }).from(pendingActions).where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'mcp_add'), eq(pendingActions.state, 'open'))))
        .filter((a) => {
          const card = a.payload as McpAddPayload;
          return card.serverId === serverId || card.url === url;
        })
        .map((a) => a.id);
  const envs = await d.db.transaction(async (tx) => {
    const out: Array<Envelope | null> = [];
    for (const id of open) out.push(await patchMcpCardTx(tx, { userId, actionId: id, serverId, state: 'done', statusText: '연결했어요' }));
    return out;
  });
  for (const env of envs) if (env) await publishEnvelope(d.redis, userId, env);
  await mcpChanged(d, userId);
  return open.length > 0;
}

/** 확인한 비밀 값을 저장하고 카드를 닫는다. 채팅에서 시작한 연결이면 도구를 말한다. */
export async function keepMcp(d: McpAttachDeps, t: McpAttachWho, server: McpServerConfig, secret: McpSecret, tools: McpTool[]): Promise<void> {
  await keep(d, t, server, secret, tools);
  const carded = await closeCards(d, t, server);
  if (t.chat || carded) await announceMcp(d.queue, { userId: t.userId, serverId: server.id, ...(t.read ? { read: true } : {}) });
}

/** 키(토큰)를 확인하고, 저장하고, 카드를 닫는다. 읽은 도구를 돌려준다. */
export async function connectMcpKey(d: McpAttachDeps, t: McpAttachTarget, token: string): Promise<McpTool[]> {
  const server: McpServerConfig = { ...userServerConfig(t.row), auth: 'token' };
  const tools = await probe(server, token, d.fetch);
  if (tools === 'unauthorized') throw new McpUserError('mcp_token_rejected');
  await keepMcp(d, t, server, { access: token }, tools);
  return tools;
}

export type McpStarted =
  | { kind: 'connected'; tools: McpTool[] }
  | { kind: 'device'; userCode: string; verificationUri: string; expiresAt: Date; authHost?: string };

/** 토큰이나 로그인 화면이 필요한 갈래. 부르는 쪽마다 다르다. */
export interface McpStartBranches<R> {
  /** 토큰을 받아야 한다. */
  key(why: McpKeyReason): Promise<R>;
  /** PKCE 로 로그인한다. `register` 가 null 이면 등록하지 못한 것이다. */
  oauth(found: UserDiscovery, register: () => Promise<McpClientInfo | null>): Promise<R>;
}

/** 연결 방식을 고른다. 토큰 없이 → device grant → OAuth → 토큰 입력. */
export async function startMcp<R>(d: McpAttachDeps, t: McpAttachTarget, branches: McpStartBranches<R>): Promise<McpStarted | R> {
  const { userId, row, actionId } = t;
  const server = userServerConfig(row);
  const serverId = server.id;
  const [before] = await d.db.select({ status: mcpConnections.status }).from(mcpConnections).where(and(eq(mcpConnections.userId, userId), eq(mcpConnections.serverId, serverId)));
  // 토큰 없이 연결했다가 「다시 연결」이 된 서버는 방식을 다시 고른다.
  if (!(row.auth === 'none' && before?.status === 'reconnect')) {
    const tools = await probe({ ...server, auth: 'none' }, '', d.fetch);
    if (tools !== 'unauthorized') {
      await keepMcp(d, t, { ...server, auth: 'none' }, { access: '' }, tools);
      return { kind: 'connected', tools };
    }
  }
  const found = await discoverUser(server, d.fetch);
  if (typeof found === 'string') return branches.key(found);
  // 등록은 연결할 때마다 새로 한다(고른 방식마다 grant 가 다르다).
  await d.db.delete(mcpClients).where(eq(mcpClients.serverId, serverId));
  const register = (grantTypes: string[]) =>
    clientFor({ db: d.db, settings: d.settings, server, metadata: found.metadata, redirectUri: d.redirectUri, fetch: d.fetch, grantTypes }).catch((e: unknown) => {
      d.warn(server, 'register', e);
      return null;
    });
  if (!found.device) return branches.oauth(found, () => register(['authorization_code', 'refresh_token']));
  const client = await register(['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token']);
  if (!client) return branches.key('no_register');
  const device = await authorizeDevice({ server, endpoint: found.device, client, allowHosts: d.settings.user.allowHosts, fetch: d.fetch });
  const chat = t.chat || !!actionId;
  const oauth: DeviceFlowOAuth = { metadata: found.metadata, client, ...(chat ? { chat } : {}) };
  const expiresAt = new Date(d.now().getTime() + device.expiresInSeconds * 1000);
  const [flow] = await d.db.transaction(async (tx) => {
    await tx.delete(mcpDeviceFlows).where(and(eq(mcpDeviceFlows.userId, userId), eq(mcpDeviceFlows.serverId, serverId)));
    return tx.insert(mcpDeviceFlows).values({ userId, serverId, actionId: actionId ?? null, deviceCode: device.deviceCode, userCode: device.userCode, verificationUri: device.verificationUri, intervalSeconds: device.intervalSeconds, oauth, expiresAt }).returning();
  });
  await enqueueDevicePoll(d.queue, { userId, flowId: flow!.id, round: flow!.round }, device.intervalSeconds);
  const shown = { userCode: device.userCode, verificationUri: device.verificationUri, ...otherHost(server, device.verificationUri) };
  if (chat) await sayMcp(d, { userId, clientId: `mcp-device:${flow!.id}`, text: deviceText(server.name, shown), record: '승인 안내함' });
  return { kind: 'device', expiresAt, ...shown };
}
