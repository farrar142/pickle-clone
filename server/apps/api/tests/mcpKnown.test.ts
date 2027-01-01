// 알려진 서비스의 기본 목록(명세 21 §10): 환경값이 다 있는 것만 보이고, 운영자 파일이 이긴다.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { authorizationUrl, discover } from '@pickle/core/mcp/oauth.js';
import { mcpDefinitions, nodeBeginParams } from '@pickle/core/mcp/node.js';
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

  // 각 서비스의 공식 문서가 적은 허락 주소로 만든다. 요청 주소가 바뀌면 여기서 드러난다.
  it.each([
    ['slack', 'SLACK_MCP', 'https://slack.com/oauth/v2_user/authorize', 'search:read.public,search:read.private,search:read.mpim,search:read.im,search:read.files,search:read.users,channels:history,groups:history,mpim:history,im:history,channels:read,groups:read,mpim:read,im:read,chat:write,users:read'],
    ['ms365', 'MS365_MCP', 'https://login.microsoftonline.com/tenant/oauth2/v2.0/authorize', 'api://workiq.svc.cloud.microsoft/WorkIQAgent.Ask offline_access'],
    ['github', 'GITHUB_MCP', 'https://github.com/login/oauth/authorize', 'repo read:org read:user'],
    ['x', 'X_MCP', 'https://x.com/i/oauth2/authorize', 'tweet.read tweet.write users.read offline.access'],
  ])('%s 의 허락 요청 주소', async (id, prefix, endpoint, scope) => {
    const server = loadMcpSettings(pair(prefix)).servers.find((s) => s.id === id)!;
    // X 는 인증 서버 찾기를 내지 않아 적어 둔 값을 쓴다.
    const metadata = server.metadata ? (await discover(server, async () => Promise.reject(new Error('부르지 않는다')))).metadata : { issuer: new URL(endpoint).origin, authorization_endpoint: endpoint, token_endpoint: 'https://token.example/token', response_types_supported: ['code'] };
    const { url } = await authorizationUrl({ metadata, client: { client_id: 'client' }, scope: server.scope!, redirectUri: 'https://pickle.test/v1/mcp/callback', state: 's' });
    const asked = new URL(url);
    expect(asked.origin + asked.pathname).toBe(endpoint);
    const query = Object.fromEntries(asked.searchParams);
    expect(query.code_challenge).toBeTruthy();
    delete query.code_challenge;
    expect(query).toEqual({
      response_type: 'code',
      client_id: 'client',
      redirect_uri: 'https://pickle.test/v1/mcp/callback',
      state: 's',
      scope,
      code_challenge_method: 'S256',
      // 범위에 offline_access 가 있으면 SDK 가 동의를 다시 묻게 한다.
      ...(scope.split(' ').includes('offline_access') ? { prompt: 'consent' } : {}),
    });
    // 노드를 거쳐 시작해도 같은 범위를 보낸다.
    const definitions = mcpDefinitions(server, { metadata: { ...metadata, token_endpoint_auth_methods_supported: ['client_secret_post'] }, client: { client_id: 'client', client_secret: 'x' } })!;
    expect(JSON.parse(definitions.bytes.toString()).mcp_app).toMatchObject({ scope_param: 'scope', authorize: { allowed: ['scope'] } });
    expect(nodeBeginParams(server)).toEqual({ scope });
  });
});
