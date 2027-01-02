// 로그인 화면을 서버 브라우저에서 지나는 연결 작업(명세 23 §6). 작업은 api(「연결」)와 worker(바로 확인)가 만들고,
// 인가 주소를 여는 흐름과 교환은 worker 가 이 함수들로 한다.
import { randomBytes } from 'node:crypto';
import { and, eq, gt, inArray } from 'drizzle-orm';
import { mcpFlows, mcpUserServers, tasks, type DbExecutor } from '@pickle/db';
import { ACTIVE_STATUSES, createTaskCard, userLocale, type TaskCardState } from '@pickle/events';
import { localize } from '@pickle/protocol';
import { VaultError, type VaultRecord } from '@pickle/vault';
import { launcherUrlOf } from '../base/config.js';
import type { FeatureDeps } from '../base/feature.js';
import { NODE_FLOW } from '../base/nodeFlow.js';
import { keepMcp, McpAttachError, releaseMcp, type McpAttachDeps } from './attach.js';
import { saveConnection } from './connection.js';
import { checkAddress, McpBlocked } from './fetch.js';
import { MCP_NODE_PROVIDER, mcpDefinitions, nodeBeginParams, type NodeMcpRecord } from './node.js';
import { authorizationUrl, clientFor, exchangeCode, type McpOAuth, type McpSecret } from './oauth.js';
import type { McpServerConfig, McpSettings } from './servers.js';
import { browserUrl, discoverUser, McpUserError, probe } from './userConnect.js';
import { userServerConfig, type McpUserServerRow } from './userServers.js';

/** 연결 작업의 흐름 수명. 늦게 답해 화면을 다시 열면 새로 잰다. */
export const SERVER_FLOW_TTL_MS = 30 * 60_000;

/** 로그인 화면을 서버 브라우저로 지날 수 있는 배포인가(`GET /v1/features` 의 `mcpServerBrowser`). */
export const mcpServerBrowser = (settings: McpSettings, env: NodeJS.ProcessEnv): boolean => settings.user.enabled && !!launcherUrlOf(env);

/** 노드를 쓰는 길이 막혀 휴대폰 브라우저로만 끝낼 수 있다(게이트가 옛 판인 배포 등). */
export class McpPhoneOnly extends Error {
  constructor(options?: ErrorOptions) {
    super('mcp login is only possible on the phone', options);
    this.name = 'McpPhoneOnly';
  }
}

/** 연결 작업을 연결 없이 끝내는 까닭(명세 23 §6). 「휴대폰에서 로그인」으로 마칠 수 있다. */
export const MCP_STOPS = {
  blocked: '로그인 화면에서 여기서는 풀 수 없는 확인이 나왔어요.',
  refused: '로그인 서버가 로그인을 거절했어요.',
  declined: '카드에서 그만두셨어요.',
  expired: '카드가 만료됐어요.',
  account: '로그인한 계정을 확인하지 못했어요.',
  limit: '허락 카드를 더 띄울 수 없었어요.',
} as const;

export class McpStopped extends Error {
  constructor(readonly reason: keyof typeof MCP_STOPS) {
    super(`mcp login stopped: ${reason}`);
    this.name = 'McpStopped';
  }
}

/** 작업 제목. 같은 글이 노드의 동의 기록 설명이다. */
export const connectTitle = (name: string): string => `${name} 연결`;

/** 연결 작업의 모델에게 넘기는 첫 말. 주소는 싣지 않는다. */
export const connectInstruction = (name: string): string => `${name} 연결을 위해 로그인해 줘. 로그인 화면은 이미 열려 있어.`;

/** 작업 카드를 띄우고 `computer` 큐에 넣는 데 드는 것. */
export type ConnectTaskDeps = Pick<FeatureDeps, 'db' | 'redis'> & { queues: { computerQueue?: Pick<NonNullable<FeatureDeps['queues']['computerQueue']>, 'enqueue'> } };

const activeTask = (userId: string, serverId: string) => and(eq(tasks.userId, userId), eq(tasks.mcpServerId, serverId), inArray(tasks.status, [...ACTIVE_STATUSES]));

/** 이 서버의 끝나지 않은 연결 작업. 같은 서버의 연결 작업은 하나다. */
export async function activeConnectTask(db: DbExecutor, userId: string, serverId: string): Promise<{ id: string; status: string } | null> {
  const [row] = await db.select({ id: tasks.id, status: tasks.status }).from(tasks).where(activeTask(userId, serverId)).limit(1);
  return row ?? null;
}

/** 연결 작업을 만들고 `computer` 큐에 넣는다. 끝나지 않은 작업이 있으면 그것이다. 서버를 그사이 지웠으면 null. */
export async function openConnectTask(deps: ConnectTaskDeps, o: { userId: string; serverId: string }): Promise<string | null> {
  const made = await deps.db.transaction(async (tx) => {
    // 서버 행을 잠가 같은 서버의 작업이 둘 생기지 않게 한다.
    const [row] = await tx.select().from(mcpUserServers).where(and(eq(mcpUserServers.userId, o.userId), eq(mcpUserServers.id, o.serverId))).for('update');
    if (!row) return null;
    // 제목은 사용자에게 보이는 서버 글이라 사용자의 말로 저장한다.
    const title = localize(await userLocale(tx, o.userId), connectTitle(row.name));
    const open = await activeConnectTask(tx, o.userId, o.serverId);
    if (open) return { taskId: open.id, title, queued: open.status === 'queued' };
    const [task] = await tx
      .insert(tasks)
      .values({ userId: o.userId, title, status: 'queued', mcpServerId: o.serverId, handoff: { messages: [{ role: 'user', content: connectInstruction(row.name) }], calls: [] } })
      .returning({ id: tasks.id });
    return { taskId: task!.id, title, queued: true };
  });
  if (!made) return null;
  // 카드를 만들기 전에 끊긴 작업은 여기서 마저 잇는다. 카드도 큐도 여러 번 불러도 하나다.
  if (made.queued) {
    const state: TaskCardState = { title: made.title, status: 'queued', currentLabel: null, startedAt: null, finishedAt: null, steps: [] };
    await createTaskCard(deps.db, deps.redis, { userId: o.userId, taskId: made.taskId, state });
    await deps.queues.computerQueue!.enqueue(made.taskId, o.userId);
  }
  return made.taskId;
}

/** 노드가 토큰을 들 수 있는 앱이면 노드에서 동의를 시작한다. 아니면 null. */
export async function beginNode(d: Pick<McpAttachDeps, 'vault' | 'redirectUri'>, userId: string, keyId: string, server: McpServerConfig, oauth: McpOAuth): Promise<{ url: string; state: string } | null> {
  const node = d.vault.connected;
  const definitions = node && mcpDefinitions(server, oauth, node);
  if (!node || !definitions) return null;
  try {
    const begun = await node.oauthBegin({ userId, keyId, definitions, provider: MCP_NODE_PROVIDER, client: { clientId: oauth.client.client_id, redirectUri: d.redirectUri }, params: nodeBeginParams(server), operatorState: randomBytes(32).toString('base64url') });
    return { url: begun.authorizationUrl, state: begun.state };
  } catch (e) {
    // 우리가 만든 정의를 받지 않는 노드(봉인 환경)는 토큰을 봉해 두는 방식으로 간다.
    if (e instanceof VaultError && e.code === 'not_allowed') return null;
    throw e;
  }
}

/** 노드가 승인 코드를 바꿔 토큰을 든다. 도구 목록은 아직 읽지 않았다(부른 쪽이 읽는다). */
export async function completeNode(d: Pick<McpAttachDeps, 'db' | 'vault' | 'queue' | 'redirectUri'>, userId: string, server: McpServerConfig, oauth: McpOAuth, flow: { state: string; code: string }): Promise<VaultRecord> {
  const node = d.vault.connected!;
  const definitions = mcpDefinitions(server, oauth, node)!;
  const done = await node.oauthComplete({ userId, definitions, state: flow.state, code: flow.code, context: connectTitle(server.name), client: { clientId: oauth.client.client_id, clientSecret: oauth.client.client_secret ?? '', redirectUri: d.redirectUri } });
  const record: NodeMcpRecord = {
    ...done.record,
    mcp: {
      definitions: definitions.bytes.toString('base64'),
      clientId: oauth.client.client_id,
      // 운영자가 환경 변수로 준 비밀은 행에 두지 않는다.
      ...(oauth.client.client_secret && !server.clientSecretEnv ? { clientSecret: oauth.client.client_secret } : {}),
      refresh: (done.public as { has_refresh_token?: unknown }).has_refresh_token === true,
    },
  };
  const before = await d.db.transaction(async (tx) => {
    if (server.user) await tx.update(mcpUserServers).set({ auth: 'oauth' }).where(and(eq(mcpUserServers.userId, userId), eq(mcpUserServers.id, server.id)));
    // 도구 목록은 아직 읽지 않았다(`null`). worker 의 정리가 남은 것을 다시 읽는다.
    return saveConnection(tx, { userId, serverId: server.id, record, tools: null });
  });
  if (before) await releaseMcp(d.queue, { userId, serverId: server.id, record: before, revoke: false });
  return record;
}

export interface McpTaskFlow {
  userId: string;
  keyId: string;
  taskId: string;
  row: McpUserServerRow;
}

const GRANTS = ['authorization_code', 'refresh_token'];

/** 서버 브라우저가 열 인가 주소와 새 흐름. 그 작업의 옛 흐름은 버린다. 주소는 저장하지 않는다. */
export async function startTaskFlow(d: McpAttachDeps, t: McpTaskFlow): Promise<{ url: string; state: string; supported: string[] }> {
  const server = userServerConfig(t.row);
  const found = await discoverUser(server, d.fetch);
  if (typeof found === 'string') throw new McpUserError('mcp_auth_unsupported');
  const client = await clientFor({ db: d.db, settings: d.settings, server, metadata: found.metadata, redirectUri: d.redirectUri, fetch: d.fetch, grantTypes: GRANTS }).catch((e: unknown) => {
    d.warn(server, 'register', e);
    throw new McpUserError('mcp_connect_failed');
  });
  const oauth: McpOAuth = { metadata: found.metadata, client, resource: server.url };
  const begun = await beginNode(d, t.userId, t.keyId, server, oauth).catch((e: unknown) => {
    if (!(e instanceof VaultError)) throw e;
    if (e.code === 'delegation_absent') throw new McpAttachError('access_off');
    d.warn(server, 'begin', e);
    throw new McpPhoneOnly({ cause: e });
  });
  const state = begun?.state ?? randomBytes(32).toString('base64url');
  const made = begun ? { url: begun.url, codeVerifier: NODE_FLOW } : await authorizationUrl({ ...oauth, redirectUri: d.redirectUri, state });
  const url = browserUrl(server, made.url, d.settings.user.allowHosts);
  await checkAddress(url, d.settings.user).catch((e: unknown) => {
    throw e instanceof McpBlocked ? new McpUserError('mcp_address_blocked') : e;
  });
  await d.db.transaction(async (tx) => {
    await tx.delete(mcpFlows).where(eq(mcpFlows.taskId, t.taskId));
    await tx.insert(mcpFlows).values({ state, userId: t.userId, taskId: t.taskId, serverId: server.id, issuer: found.metadata.issuer, codeVerifier: made.codeVerifier, expiresAt: new Date(d.now().getTime() + SERVER_FLOW_TTL_MS) });
  });
  return { url, state, supported: found.scopes ?? [] };
}

/**
 * 서버 브라우저에서 잡은 `code` 를 바꿔 저장한다. 흐름은 그 작업·그 사용자의 것이어야 하고 한 번만 쓴다.
 * `no_flow`: 흐름이 없거나 만료됐다. `node`: 노드가 토큰을 들었다 — 부른 쪽이 도구를 읽고 알린다.
 */
export async function finishTaskFlow(d: McpAttachDeps, t: McpTaskFlow & { state: string; code: string; iss?: string }): Promise<'connected' | 'node' | 'no_flow'> {
  const server = userServerConfig(t.row);
  const [flow] = await d.db
    .delete(mcpFlows)
    .where(and(eq(mcpFlows.state, t.state), eq(mcpFlows.taskId, t.taskId), eq(mcpFlows.userId, t.userId), eq(mcpFlows.serverId, server.id), gt(mcpFlows.expiresAt, d.now())))
    .returning();
  if (!flow) return 'no_flow';
  if (t.iss !== undefined && t.iss !== flow.issuer) throw new McpUserError('mcp_connect_failed');
  const found = await discoverUser(server, d.fetch);
  if (typeof found === 'string' || found.metadata.issuer !== flow.issuer) throw new McpUserError('mcp_connect_failed');
  const client = await clientFor({ db: d.db, settings: d.settings, server, metadata: found.metadata, redirectUri: d.redirectUri, fetch: d.fetch, grantTypes: GRANTS });
  const oauth: McpOAuth = { metadata: found.metadata, client, resource: server.url };
  if (flow.codeVerifier === NODE_FLOW) {
    await completeNode(d, t.userId, server, oauth, { state: flow.state, code: t.code });
    return 'node';
  }
  const exchanged = await exchangeCode({ ...oauth, code: t.code, codeVerifier: flow.codeVerifier, redirectUri: d.redirectUri, fetch: d.fetch, now: d.now().getTime() });
  // 노드가 있는데 여기까지 온 것은 노드가 들 수 없는 앱이다.
  const secret: McpSecret = d.vault.connected ? { ...exchanged, sealed: true } : exchanged;
  const asOAuth: McpServerConfig = { ...server, auth: 'oauth' };
  const tools = await probe(asOAuth, secret.access, d.fetch);
  if (tools === 'unauthorized') throw new McpUserError('mcp_connect_failed');
  await keepMcp(d, { userId: t.userId, keyId: t.keyId, chat: true, read: true }, asOAuth, secret, tools);
  return 'connected';
}
