// 알려진 서비스의 기본 목록(명세 21 §10): 환경값이 다 있는 것만 보이고, 운영자 파일이 이긴다.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { authorizationUrl, discover } from '@pickle/core/mcp/oauth.js';
import { loadMcpSettings, warnMissingMcpEnv } from '@pickle/core/mcp/servers.js';

const ids = (env: Record<string, string>) => loadMcpSettings(env).servers.map((s) => s.id);
const pair = (prefix: string) => ({ [`${prefix}_CLIENT_ID`]: 'client', [`${prefix}_CLIENT_SECRET`]: 'hidden-value' });

describe('MCP 기본 목록', () => {
  it('값이 없으면 비어 있고, 켜는 값이나 등록 값 둘이 다 있는 것만 오른다', () => {
    expect(ids({})).toEqual([]);
    expect(ids({ MCP_NOTION: '0' })).toEqual([]);
    expect(ids({ MCP_NOTION: '1', ...pair('SLACK_MCP'), ...pair('MS365_MCP'), ...pair('GITHUB_MCP'), ...pair('X_MCP') })).toEqual(['notion', 'slack', 'ms365', 'github', 'x']);
  });

  it('짝의 한쪽만 있으면 감추고 빠진 이름만 남긴다', () => {
    const settings = loadMcpSettings({ SLACK_MCP_CLIENT_ID: 'client', GITHUB_MCP_CLIENT_SECRET: 'hidden-value' });
    expect(settings.servers).toEqual([]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    warnMissingMcpEnv(settings);
    const line = warn.mock.calls.flat().join(' ');
    warn.mockRestore();
    expect(line).toContain('SLACK_MCP_CLIENT_SECRET, GITHUB_MCP_CLIENT_ID');
    expect(line).not.toContain('hidden-value');
  });

  it('운영자 파일에 같은 id 가 있으면 파일이 이긴다', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mcp-known-'));
    const file = join(dir, 'servers.json');
    writeFileSync(file, JSON.stringify([{ id: 'notion', name: '우리 Notion', url: 'https://mcp.example.com/mcp', auth: 'token' }]));
    const { servers } = loadMcpSettings({ MCP_SERVERS_FILE: file, MCP_NOTION: '1' });
    rmSync(dir, { recursive: true, force: true });
    expect(servers.map((s) => [s.id, s.name])).toEqual([['notion', '우리 Notion']]);
  });

  it('인증 서버 찾기를 내지 않는 X 는 적어 둔 주소와 범위로 허락을 받는다', async () => {
    const x = loadMcpSettings(pair('X_MCP')).servers[0]!;
    const { metadata } = await discover(x, async () => Promise.reject(new Error('부르지 않는다')));
    const { url } = await authorizationUrl({ metadata, client: { client_id: 'client' }, scope: x.scope!, redirectUri: 'https://pickle.test/v1/mcp/callback', state: 's' });
    const asked = new URL(url);
    expect(asked.origin + asked.pathname).toBe('https://x.com/i/oauth2/authorize');
    expect(asked.searchParams.get('scope')).toContain('offline.access');
    expect(asked.searchParams.get('code_challenge_method')).toBe('S256');
  });
});
