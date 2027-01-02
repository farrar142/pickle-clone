// 이름이나 사이트로 주소를 찾아 채팅에 알리는 일(명세 23 §3). 채팅 도구와 찾기 작업이 함께 쓴다.
import { and, eq } from 'drizzle-orm';
import { DEFAULT_PROVIDER } from '@pickle/agent';
import { mcpConnections, tasks, vaultKeys } from '@pickle/db';
import { createTaskCard, userLocale, type TaskCardState } from '@pickle/events';
import { localize } from '@pickle/protocol';
import type { VaultRecord } from '@pickle/vault';
import type { FeatureDeps } from '../base/feature.js';
import { markColumns, NO_MARKS, type Marks } from '../base/marks.js';
import { offerKeyCard, offerMcpCard } from './addCard.js';
import { registryDirectory, type McpCandidate, type McpWanted } from './directory.js';
import { listedServers } from './listed.js';
import { keyText, sayMcp } from './say.js';
import type { McpSettings } from './servers.js';
import { userServerName, userServerRows } from './userServers.js';

/** 찾기 하나. 작업으로 넘길 때 `tasks.handoff.find` 에 담는다. */
export interface McpFind extends McpWanted {
  /** 사용자가 MCP 라고 말했다. */
  saidMcp?: boolean;
  /** 확인한 주소가 401 이었다. 못 찾았고 MCP 라고 말했으면 이 주소의 키 칸이 열린 카드를 띄운다. */
  keyUrl?: string;
}

export const saysMcp = (said: string): boolean => /mcp|엠씨피|엠시피/i.test(said);

/** 앱에 이미 있는 연결의 이름. 사용자가 더한 서버가 같은 이름이면 호스트를 붙인다. */
export const BUILT_IN = ['구글', 'Google', '네이버', '네이버 메일', 'Naver', 'Microsoft', 'Outlook'];

/** 같은 도메인을 다시 찾지 않는 기간과, 못 찾은 이름을 연결 요청으로 남길 수 있는 기간(우리 값). */
const SEARCHED_SECONDS = 60 * 60;
const MISSED_SECONDS = 24 * 60 * 60;
const searchedKey = (userId: string, domain: string) => `mcp-searched:${userId}:${domain}`;
const missedKey = (userId: string) => `mcp-missed:${userId}`;

/** 방금 못 찾은 이름. */
export const missedName = (deps: Pick<FeatureDeps, 'redis'>, userId: string): Promise<string | null> => deps.redis.get(missedKey(userId));
export const dropMissed = async (deps: Pick<FeatureDeps, 'redis'>, userId: string): Promise<void> => void (await deps.redis.del(missedKey(userId)));

/** 연결이 살아 있다: 끊기거나 만료되지 않았고, 지금 암호화 키로 토큰을 열 수 있다. */
export async function isHealthy(deps: Pick<FeatureDeps, 'db'>, userId: string, serverId: string, keyId: string | undefined): Promise<boolean> {
  const [row] = await deps.db.select().from(mcpConnections).where(and(eq(mcpConnections.userId, userId), eq(mcpConnections.serverId, serverId)));
  return row?.status === 'connected' && (row.keyRecord as VaultRecord | null)?.key_id === keyId;
}

/** 찾은 주소의 확인 카드를 올린다. 누르기 전에는 접속하지 않는다. 새로 만든 카드가 없으면 false. */
export async function offerFound(
  deps: Pick<FeatureDeps, 'db' | 'redis'>,
  settings: McpSettings,
  o: { userId: string; name: string; candidates: readonly McpCandidate[]; taskId?: string },
): Promise<boolean> {
  const rows = await userServerRows(deps.db, o.userId);
  const taken = [...(await listedServers(deps.db, settings)).map((s) => s.name), ...BUILT_IN];
  const [key] = await deps.db.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, o.userId)).limit(1);
  let made = false;
  for (const { url, host, source } of o.candidates) {
    const same = rows.find((r) => r.url === url);
    const connected = !!same && (await isHealthy(deps, o.userId, same.id, key?.keyId));
    const name = same?.name ?? userServerName(o.name, o.name, host, taken);
    made = (await offerMcpCard(deps, { userId: o.userId, url, name, host, connected, source, ...(o.taskId ? { taskId: o.taskId } : {}) })) || made;
  }
  return made;
}

/** 사이트를 알 때(확인한 주소가 MCP 가 아니었다)와 이름만 알 때의 말. */
function missedText({ name, domain, saidMcp }: McpFind, computer: boolean): string {
  if (domain) return computer ? '이 사이트는 MCP 가 없어요. 로그인을 저장해 두면 브라우저로 해 드려요.' : '이 사이트는 MCP 가 없어요. 연결 요청을 남겨 둘까요?';
  const ask = computer ? '로그인해서 쓰는 사이트면 사이트 주소를 알려 주세요. 그런 곳이 아니면 연결 요청을 남겨 둘까요?' : '연결 요청을 남겨 둘까요?';
  return [`「${name}」의 주소를 찾지 못했어요. ${ask}`, ...(saidMcp ? ['MCP 주소를 알고 있으면 알려 주셔도 돼요.'] : [])].join('\n');
}

/** 못 찾았다. 연결 요청으로 남길 이름을 적어 두고, 채팅에 할 말을 낸다. 확인한 주소가 키를 요구했으면 키 칸이 열린 카드를 띄운다. */
export async function missed(deps: Pick<FeatureDeps, 'db' | 'redis'>, o: { userId: string; find: McpFind; computer: boolean }): Promise<string> {
  const { find, userId } = o;
  await deps.redis.set(missedKey(userId), find.domain ?? find.name, 'EX', MISSED_SECONDS);
  if (find.keyUrl && find.saidMcp) {
    const { host, href } = new URL(find.keyUrl);
    await offerKeyCard(deps, { userId, url: href, host, name: find.name });
    return keyText(find.name);
  }
  return missedText(find, o.computer);
}

/** 작업에 넘기는 말은 고정 문장이다. */
const instruction = ({ name, spelling, domain }: McpFind): string =>
  domain ? `${domain} 사이트의 MCP 서버 주소를 찾아 줘.` : `「${name}」${spelling ? ` (${spelling})` : ''}의 MCP 서버 주소를 찾아 줘.`;

/** 검색과 페이지 읽기만 하는 찾기 작업을 만든다. */
async function queueFind(deps: FeatureDeps, o: { userId: string; messageId: string; find: McpFind; marks?: Marks }): Promise<void> {
  // 제목은 사용자에게 보이는 서버 글이라 사용자의 말로 저장한다.
  const title = localize(await userLocale(deps.db, o.userId), `${o.find.domain ?? o.find.name} 연결 주소 찾기`);
  const provider = deps.router?.providerFor?.(o.userId) ?? DEFAULT_PROVIDER;
  const [task] = await deps.db
    .insert(tasks)
    .values({ userId: o.userId, messageId: o.messageId, title, status: 'queued', ...markColumns(o.marks ?? NO_MARKS), handoff: { provider, messages: [{ role: 'user', content: instruction(o.find) }], calls: [], find: o.find } })
    .returning({ id: tasks.id });
  const state: TaskCardState = { title, status: 'queued', currentLabel: null, startedAt: null, finishedAt: null, steps: [] };
  await createTaskCard(deps.db, deps.redis, { userId: o.userId, taskId: task!.id, state });
  await deps.queues.computerQueue!.enqueue(task!.id, o.userId);
}

/**
 * 레지스트리를 묻고, 없으면 서버 브라우저의 찾기 작업을 만든다. 둘 다 안 되면 못 찾았다고 말한다.
 * 확인한 주소에서 온 도메인은 한 번만 찾는다. 끝난 말은 채팅에 남긴다.
 */
export async function searchMcp(
  deps: FeatureDeps,
  settings: McpSettings,
  o: { userId: string; messageId: string; find: McpFind; computer: boolean; marks?: Marks },
): Promise<'card' | 'queued' | 'missed'> {
  const { userId, messageId, find } = o;
  const fresh = !find.domain || (await deps.redis.set(searchedKey(userId, find.domain), '1', 'EX', SEARCHED_SECONDS, 'NX')) === 'OK';
  if (fresh) {
    const candidates = await registryDirectory(settings).find(find);
    if (candidates.length) {
      await dropMissed(deps, userId);
      if (!(await offerFound(deps, settings, { userId, name: find.name, candidates }))) {
        await sayMcp(deps, { userId, clientId: `mcp-found:${messageId}`, text: '위 연결 카드에서 「연결」을 눌러 주세요.' });
      }
      return 'card';
    }
    if (o.computer) {
      await dropMissed(deps, userId);
      await sayMcp(deps, { userId, clientId: `mcp-finding:${messageId}`, text: `「${find.domain ?? find.name}」의 주소를 찾아볼게요.` });
      await queueFind(deps, { userId, messageId, find, marks: o.marks });
      return 'queued';
    }
  }
  await sayMcp(deps, { userId, clientId: `mcp-missed:${messageId}`, text: await missed(deps, { userId, find, computer: o.computer }) });
  return 'missed';
}
