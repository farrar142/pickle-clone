// 알려진 서비스의 기본 목록(명세 21 §10). 켜는 환경값이 다 있는 것만 목록에 오르고, 기본은 모두 꺼짐이다.
import type { McpServerConfig } from './servers.js';

type Env = Record<string, string | undefined>;

const registered = (prefix: string) => ({ clientIdEnv: `${prefix}_CLIENT_ID`, clientSecretEnv: `${prefix}_CLIENT_SECRET` });

/** 로그인할 때 요청하는 권한. Slack 은 사용자 권한을 `scope` 에 쉼표로, 나머지는 공백으로 잇는다. */
const SLACK_SCOPES = [
  'search:read.public',
  'search:read.private',
  'search:read.mpim',
  'search:read.im',
  'search:read.files',
  'search:read.users',
  'channels:history',
  'groups:history',
  'mpim:history',
  'im:history',
  'channels:read',
  'groups:read',
  'mpim:read',
  'im:read',
  'chat:write',
  'users:read',
];
const MS365_SCOPES = ['api://workiq.svc.cloud.microsoft/WorkIQAgent.Ask', 'offline_access'];
const GITHUB_SCOPES = ['repo', 'read:org', 'read:user'];
const X_SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'offline.access'];

const KNOWN: readonly (McpServerConfig & { switchEnv?: string })[] = [
  // 동적 등록이라 등록 값이 없다. 켜는 값만 본다.
  { id: 'notion', name: 'Notion', url: 'https://mcp.notion.com/mcp', auth: 'oauth', switchEnv: 'MCP_NOTION' },
  { id: 'slack', name: 'Slack', url: 'https://mcp.slack.com/mcp', auth: 'oauth', ...registered('SLACK_MCP'), scope: SLACK_SCOPES.join(',') },
  { id: 'ms365', name: 'Microsoft 365', url: 'https://workiq.svc.cloud.microsoft/mcp', auth: 'oauth', ...registered('MS365_MCP'), scope: MS365_SCOPES.join(' ') },
  { id: 'github', name: 'GitHub', url: 'https://api.githubcopilot.com/mcp/', auth: 'oauth', ...registered('GITHUB_MCP'), scope: GITHUB_SCOPES.join(' ') },
  {
    id: 'x',
    name: 'X',
    url: 'https://api.x.com/mcp',
    auth: 'oauth',
    ...registered('X_MCP'),
    // MCP 의 인증 서버 찾기를 내지 않아 OAuth 2.0 주소를 적어 둔다.
    metadata: {
      issuer: 'https://api.x.com',
      authorization_endpoint: 'https://x.com/i/oauth2/authorize',
      token_endpoint: 'https://api.x.com/2/oauth2/token',
      revocation_endpoint: 'https://api.x.com/2/oauth2/revoke',
      response_types_supported: ['code'],
      token_endpoint_auth_methods_supported: ['client_secret_basic'],
    },
    scope: X_SCOPES.join(' '),
  },
];

/** 켜진 항목과, 짝의 한쪽만 채워 숨긴 항목에서 빠진 환경값 이름. `taken` 은 운영자 파일이 쓴 id 다(파일이 이긴다). */
export function knownServers(env: Env, taken: ReadonlySet<string>): { servers: McpServerConfig[]; missing: string[] } {
  const set = (name: string) => !!env[name]?.trim();
  const servers: McpServerConfig[] = [];
  const missing: string[] = [];
  for (const { switchEnv, ...server } of KNOWN) {
    if (taken.has(server.id)) continue;
    if (switchEnv) {
      if (env[switchEnv]?.trim() === '1') servers.push(server);
      continue;
    }
    const names = [server.clientIdEnv!, server.clientSecretEnv!];
    const empty = names.filter((name) => !set(name));
    if (!empty.length) servers.push(server);
    else if (empty.length < names.length) missing.push(...empty);
  }
  return { servers, missing };
}
