// 승인한 파트너 가운데 MCP + OAuth 방식은 운영자 목록처럼 MCP 연결 줄이 된다(명세 21 §16.11).
import { and, eq } from 'drizzle-orm';
import { partnerApplications, type Db } from '@pickle/db';
import type { McpServerConfig, McpSettings } from './servers.js';

/** 운영자 목록과 승인한 파트너. 승인을 거두면 다음 조회부터 빠진다. */
export async function listedServers(db: Db, settings: McpSettings): Promise<McpServerConfig[]> {
  const rows = await db
    .select({ id: partnerApplications.id, name: partnerApplications.name, url: partnerApplications.url })
    .from(partnerApplications)
    .where(and(eq(partnerApplications.status, 'approved'), eq(partnerApplications.method, 'mcp')))
    .orderBy(partnerApplications.createdAt);
  return [...settings.servers, ...rows.map((r) => ({ id: `p-${r.id.replaceAll('-', '').slice(-12)}`, name: r.name, url: r.url, auth: 'oauth' as const }))];
}
