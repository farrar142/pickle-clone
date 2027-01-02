// compose 를 합쳐 해석한 결과(운영·스테이징)를 본다.
//   1. 모델·연결 설정을 읽는 서비스가 모두 worker 와 같은 값을 받는다.
//   2. 스테이징의 어느 서비스에도 `.env` 의 실제 모델 자격이 들어가지 않는다.
// 이름도 서비스도 손으로 적지 않는다.
//   이름: packages/agent·apps/claude-bridge 의 src 에 있는 대문자_밑줄 낱말 전부(상수가 섞여도 양쪽이 같아 해가 없다)
//     연결 설정의 이름은 loadConnectSettings 가 읽는 것 전부
//   서비스: 진입점이 import 로 닿는 파일에서 그 env 를 읽는 함수를 부르는 역할(부르지 않고 설정만 보는 api 도 들어간다)
//   node scripts/ci/model_env_check.mjs [덧씌울 compose 파일 …]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const REFERENCE = 'worker';
/** 일부러 다르게 주는 값: `'서비스 이름': '까닭'`. */
const EXCEPTIONS = {};

const fail = (message) => {
  console.error(`✗ ${message}`);
  process.exit(1);
};
const read = (path) => readFileSync(join(root, path), 'utf8');
const sources = (dir) =>
  readdirSync(join(root, dir), { recursive: true })
    .filter((f) => f.endsWith('.ts'))
    .map((f) => join(dir, f));

const words = (dir) => sources(dir).flatMap((f) => read(f).match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g) ?? []);
const names = [...new Set([...words('server/packages/agent/src'), ...words('server/apps/claude-bridge/src')])].sort();
/** 모델을 부를 수 있게 하는 값. 로컬 모델 주소는 경로에 토큰이 들 수 있다. */
// 같은 꼴의 도구 이름 상수(`const REQUEST_SECRET = …`)는 env 가 아니다.
const declared = new Set(sources('server/packages/agent/src').flatMap((f) => [...read(f).matchAll(/\bconst ([A-Z][A-Z0-9_]+)\b/g)].map((m) => m[1])));
const credentials = names.filter((n) => !declared.has(n) && /(_API_KEY|_SECRET|_TOKEN|_CLIENT_ID|_RULE_ID|_ORGANIZATION_ID)$/.test(n) || n === 'LOCAL_MODEL_URL');
for (const name of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']) if (!names.includes(name)) fail(`소스에서 모델 env 이름을 뽑지 못했다: ${name}`);

// 모델 env 를 읽는 함수: agent 의 env 를 받는 export 전부와, 다른 패키지에서 env 를 받아 모델 env 이름을 읽는 export.
const readers = readdirSync(join(root, 'server/packages')).flatMap((pkg) =>
  sources(`server/packages/${pkg}/src`).flatMap((f) =>
    read(f)
      .split(/^(?=export )/m)
      .filter((chunk) => /\benv: (?:NodeJS\.ProcessEnv|Record<string, string \| undefined>)|: ProviderFactory/.test(chunk))
      .filter((chunk) => pkg === 'agent' || [...chunk.matchAll(/(?:env\.|\b(?:get|set)\(')([A-Z][A-Z0-9_]+)/g)].some((m) => names.includes(m[1])))
      .flatMap((chunk) => chunk.match(/^export (?:async )?(?:function|const) (\w+)/)?.[1] ?? []),
  ),
);
const readsModel = new RegExp(`\\b(?:${readers.join('|')})\\(|process\\.env\\.(?:${names.join('|')})\\b`);

/** 진입점에서 상대 경로 import 로 닿는 파일. */
function reachable(entry, seen = new Set()) {
  if (seen.has(entry) || !existsSync(join(root, entry))) return seen;
  seen.add(entry);
  for (const [, to] of read(entry).matchAll(/(?:from|import\()\s*'(\.[^']+)'/g)) reachable(join(dirname(entry), to.replace(/\.js$/, '.ts')), seen);
  return seen;
}

/** 연결 설정(메일·일정): `loadConnectSettings` 가 읽는 이름. */
const connectNames = [...new Set([...read('server/packages/protocol/src/connect.ts').split(/^(?=export )/m).find((c) => c.startsWith('export function loadConnectSettings')).matchAll(/\bget\('([A-Z][A-Z0-9_]+)'/g)].map((m) => m[1]))].sort();
if (!connectNames.includes('CONNECTIONS_ENABLED')) fail('소스에서 연결 env 이름을 뽑지 못했다');

// entrypoint.sh 의 `역할) exec node /app/server/apps/<앱>/dist/<파일>.js`
const entries = [...read('server/entrypoint.sh').matchAll(/^ *([\w-]+)\) .*?exec node \/app\/(server\/apps\/\S+?)\/dist\/(\S+?)\.js/gm)];
const callersOf = (label, pattern) => {
  const found = entries.filter(([, , app, file]) => [...reachable(`${app}/src/${file}.ts`)].some((f) => pattern.test(read(f)))).map((m) => m[1]);
  if (!found.includes(REFERENCE) || found.length < 2) fail(`${label} 설정을 읽는 서비스를 찾지 못했다: ${found}`);
  return found;
};
const groups = [
  { label: '모델', names, callers: callersOf('모델', readsModel) },
  { label: '연결', names: connectNames, callers: callersOf('연결', /(?<!function )\bloadConnectSettings\(/) },
];

const dir = mkdtempSync(join(tmpdir(), 'model-env-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
// 값은 모두 가짜다. 뽑은 이름마다 표지를 넣어, `environment` 로 한쪽만 덮으면 드러나게 한다.
const dotenv = new Map([...read('.env.example').matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)].map((m) => [m[1], m[2] || (/^(LIVEKIT_(BIND|UDP|TCP|NODE)_|PHONE_SIP_RTP_|(MCP_SERVERS_FILE|CONNECT_CATALOG_FILE|CONNECT_CATALOG_ICONS_DIR)$)/.test(m[1]) ? '' : 'dummy')]));
for (const name of [...names, ...connectNames]) dotenv.set(name, `marker-${name}`);
/** 스테이징은 연결 값을 `.env` 에 두지 않고 compose 의 기본값(가짜 구글·IMAP)으로 돈다. 표지를 두면 기본값을 빠뜨린 서비스가 가려진다. */
const writeDotenv = (omitted) => writeFileSync(join(dir, '.env'), [...dotenv].filter(([k]) => !omitted.includes(k)).map(([k, v]) => `${k}=${v}\n`).join(''));
for (const file of new Set(read('docker-compose.prod.yml').match(/\.env\.[a-z][a-z-]*/g))) writeFileSync(join(dir, file), file === '.env.claude-bridge' ? 'CLAUDE_CODE_OAUTH_TOKEN=bridge-file-token\n' : '');

const production = ['docker-compose.prod.yml', 'docker-compose.live.yml', 'docker-compose.voice.yml'];
const differences = [];
for (const [label, files] of [['운영', production], ['스테이징', [...production, 'docker-compose.staging.yml']]]) {
  writeDotenv(label === '스테이징' ? connectNames.filter((n) => n !== 'PUBLIC_BASE_URL') : []);
  const args = [...files.map((f) => join(root, f)), ...process.argv.slice(2).map((f) => resolve(f))].flatMap((f) => ['-f', f]);
  const out = execFileSync('docker', ['compose', '-p', 'model-env', ...args, '--project-directory', dir, '--profile', '*', 'config', '--format', 'json'], {
    // 셸의 env 가 보간에 끼지 않게 한다.
    env: { PATH: process.env.PATH, HOME: process.env.HOME, APP_IMAGE: 'ghcr.io/example/app:test', LIVE_BIND_IP: '127.0.0.1' },
    encoding: 'utf8',
  });
  const { services } = JSON.parse(out);
  const role = (service) => service.command?.[0];
  for (const group of groups) {
    for (const caller of group.callers) {
      const found = Object.entries(services).filter(([, s]) => role(s) === caller);
      if (found.length === 0) fail(`${label}: ${group.label} 설정을 읽는 역할 ${caller} 의 서비스가 compose 에 없다`);
      for (const [service, { environment }] of found) {
        for (const name of group.names) {
          if (`${service} ${name}` in EXCEPTIONS) continue;
          // 비밀값이 섞일 수 있어 이름만 찍는다.
          if (environment[name] !== services[REFERENCE].environment[name]) differences.push(`${label}: ${service} 의 ${name} 이 ${REFERENCE} 와 다르다`);
        }
      }
    }
  }
  if (label !== '스테이징') continue;
  for (const [service, definition] of Object.entries(services)) {
    const resolved = JSON.stringify(definition);
    if (service !== 'claude-bridge' && resolved.includes('bridge-file-token')) differences.push(`${label}: ${service} 에 .env.claude-bridge 의 토큰이 들어간다`);
    for (const name of credentials) if (resolved.includes(`marker-${name}"`)) differences.push(`${label}: ${service} 에 .env 의 ${name} 이 들어간다`);
  }
}
if (differences.length > 0) fail(`모델·연결 env 가 서비스마다 다르거나 실제 자격이 들어간다\n  ${differences.join('\n  ')}`);
console.log(`✓ 모델·연결 env 검사 통과 (${groups.map((g) => `${g.label}: ${g.callers.join('·')}`).join(' / ')})`);
