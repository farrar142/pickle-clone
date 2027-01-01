// 승인한 파트너 가운데 MCP + OAuth 방식은 운영자 목록처럼 MCP 연결 줄이 된다(명세 21 §16.11).
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { partnerApplications, type Db } from '@pickle/db';
import type { McpServerConfig, McpSettings } from './servers.js';

/** 파트너의 MCP 줄 id. */
const idOf = (uuid: string) => `p-${uuid.replaceAll('-', '').slice(-12)}`;

/** 운영자 목록과 승인한 파트너. 승인을 거두면 다음 조회부터 빠진다. [held] 는 이미 연결해 둔 id 로, 거둔 뒤에도 끊을 수 있게 남긴다. */
export async function listedServers(db: Db, settings: McpSettings, held: readonly string[] = []): Promise<McpServerConfig[]> {
  const rows = await db
    .select({ id: partnerApplications.id, name: partnerApplications.name, url: partnerApplications.url })
    .from(partnerApplications)
    .where(and(eq(partnerApplications.method, 'mcp'), or(eq(partnerApplications.status, 'approved'), held.length ? and(eq(partnerApplications.status, 'rejected'), inArray(sql`'p-' || right(replace(${partnerApplications.id}::text, '-', ''), 12)`, [...held])) : undefined)))
    .orderBy(partnerApplications.createdAt);
  return [...settings.servers, ...rows.map((r) => ({ id: idOf(r.id), name: r.name, url: r.url, auth: 'oauth' as const }))];
}
