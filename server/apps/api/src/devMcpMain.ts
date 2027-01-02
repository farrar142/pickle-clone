/** 개발·스테이징용 가짜 MCP·OAuth 서버 실행: `node dist/devMcpMain.js`. */
import { startDevMcp } from './dev/devMcp.js';

if (process.env.DEV_MCP_ALLOW !== '1') {
  console.error('개발용 가짜 MCP 는 DEV_MCP_ALLOW=1 이 있어야 뜬다(운영에 올리지 않는다)');
  process.exit(1);
}

const mcp = await startDevMcp({
  host: process.env.DEV_MCP_HOST || '127.0.0.1',
  port: Number(process.env.DEV_MCP_PORT || 8095),
  url: process.env.DEV_MCP_URL,
  publicUrl: process.env.DEV_MCP_PUBLIC_URL,
  loginUrl: process.env.DEV_MCP_LOGIN_URL,
});
console.log(`[dev-mcp] ${mcp.url} 에서 뜸(개발·스테이징용)`);
process.on('SIGTERM', () => process.exit(0));
