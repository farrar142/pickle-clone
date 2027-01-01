// 확인에 쓰는 연결 비밀(명세 11 §13): 구글·Microsoft 는 access token 을 쥔 요청 함수, 네이버는 앱 비밀번호를 worker 메모리에 1시간까지 둔다.
// 확인마다 연결과 접근을 다시 읽고, 달라졌으면 버린다.
import type { AuthedFetch } from '@pickle/core/connect/authed.js';
import { and, eq } from 'drizzle-orm';
import { connections, vaultKeys } from '@pickle/db';
import type { VaultRecord } from '@pickle/vault';
import { ConnectionClosed, openOAuth } from '@pickle/core/connect/google.js';
import { openNaverPassword, type NaverRecord } from '@pickle/core/connect/imap.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import type { ConnectionRow } from '@pickle/core/base/automationContract.js';

/** 구글의 access token 이 한 시간이라 그보다 조금 짧게 둔다. */
export const SECRET_TTL_MS = 55 * 60_000;
export const WATCH_CONTEXT = '자동화: 새 메일·일정 확인';

export type WatchSecret = { provider: 'google' | 'microsoft'; call: AuthedFetch } | { provider: 'naver'; email: string; password: string };

const held = new Map<string, { secret: WatchSecret; print: string; until: number }>();

export const forgetSecret = (connectionId: string): void => void held.delete(connectionId);

/** 실패는 `ConnectionClosed`. `locked` 는 접근 유지 기간이 지난 것이다. */
export async function watchSecret(deps: FeatureDeps, connection: Pick<ConnectionRow, 'id' | 'userId'>): Promise<WatchSecret> {
  const now = deps.now().getTime();
  for (const [id, entry] of held) if (entry.until <= now) held.delete(id);
  const o = { userId: connection.userId, connectionId: connection.id };
  const closed = (reason: ConnectionClosed['reason']): never => {
    held.delete(o.connectionId);
    throw new ConnectionClosed(reason);
  };
  const [row] = await deps.db.select().from(connections).where(and(eq(connections.id, o.connectionId), eq(connections.userId, o.userId)));
  if (!row || row.status === 'disconnecting') return closed('gone');
  if (row.status === 'reconnect') return closed('reconnect');
  const [key] = await deps.db.select({ keyId: vaultKeys.keyId, until: vaultKeys.accessUntil }).from(vaultKeys).where(eq(vaultKeys.userId, o.userId));
  if (!key?.until || key.until.getTime() <= now) return closed('locked');
  const record = row.keyRecord as VaultRecord | null;
  const print = JSON.stringify([row.mailOn, row.calendarOn, record?.id, record?.key_id, key.keyId]);
  const kept = held.get(o.connectionId);
  if (kept?.print === print) return kept.secret;
  held.delete(o.connectionId);
  const request = { ...o, context: WATCH_CONTEXT };
  const secret: WatchSecret =
    row.provider === 'naver' ? { provider: 'naver', ...(await openNaverPassword(deps, request)) } : { provider: row.provider, call: await openOAuth(deps, request) };
  // 노드를 거치는 서버에서 옛 앱이 만든 연결(`release`)은 요청마다 꺼내 기록을 남긴다(명세 03 §11). 들고 있지 않는다.
  if (!(record as NaverRecord | null)?.release) held.set(o.connectionId, { secret, print, until: now + SECRET_TTL_MS });
  return secret;
}
