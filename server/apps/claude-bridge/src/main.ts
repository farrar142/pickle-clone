import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startToolServer } from './mcp.js';
import { createBridge } from './server.js';

const env = (k: string) => (process.env[k] ?? '').trim();
const positive = (k: string, fallback: number) => (Number(env(k)) > 0 ? Math.floor(Number(env(k))) : fallback);

const token = env('MODEL_BRIDGE_TOKEN');
if (token.length < 16) {
  console.error('[claude-bridge] MODEL_BRIDGE_TOKEN 이 없거나 16자보다 짧다');
  process.exit(1);
}
const oauthToken = env('CLAUDE_CODE_OAUTH_TOKEN');
// 시험·개발에서 이 기계의 로그인을 쓸 때만 준다. 운영은 토큰을 받고 요청마다 빈 HOME 을 쓴다.
const home = env('BRIDGE_CLAUDE_HOME') || undefined;
if (!oauthToken && !home) console.warn('[claude-bridge] CLAUDE_CODE_OAUTH_TOKEN 이 없다 — 모든 호출이 인증에 실패한다');

const cwd = join(tmpdir(), 'claude-cwd');
mkdirSync(cwd, { recursive: true });

const toolServer = await startToolServer();
const server = createBridge({
  token,
  toolServer,
  claude: { bin: env('BRIDGE_CLAUDE_BIN') || 'claude', cwd, home, oauthToken: oauthToken || undefined, path: process.env.PATH },
  maxConcurrent: positive('BRIDGE_MAX_CONCURRENT', 3),
});
const port = positive('BRIDGE_PORT', 8093);
server.listen(port, env('BRIDGE_HOST') || '127.0.0.1', () => console.log(`[claude-bridge] 시작 — 포트 ${port}`));

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    server.close(() => void toolServer.close().then(() => process.exit(0)));
    server.closeIdleConnections();
  });
}
