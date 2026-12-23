// 모델을 부르는 서비스가 모두 worker 와 같은 모델 env 를 받는지, compose 를 합쳐 해석한 결과로 본다(운영·스테이징).
// 이름도 서비스도 손으로 적지 않는다: 이름은 packages/agent/src 의 대문자_밑줄 낱말 전부(상수가 섞여도 양쪽이 같아 해가 없다),
// 서비스는 apps/*/src 에서 createModelRouter 를 부르는 진입점이다.
//   node scripts/ci/model_env_check.mjs [덧씌울 compose 파일 …]
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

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

const names = [...new Set(sources('server/packages/agent/src').flatMap((f) => read(f).match(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g) ?? []))].sort();
if (!names.includes('ANTHROPIC_BASE_URL')) fail('server/packages/agent/src 에서 모델 env 이름을 뽑지 못했다');

// entrypoint.sh 의 `역할) exec node /app/server/apps/<앱>/dist/<파일>.js`
const roles = new Map([...read('server/entrypoint.sh').matchAll(/^ *([\w-]+)\) .*?exec node \/app\/(server\/apps\/\S+?\.js)/gm)].map((m) => [m[2], m[1]]));
const callers = readdirSync(join(root, 'server/apps'))
  .flatMap((app) => sources(`server/apps/${app}/src`))
  .filter((f) => /\bcreateModelRouter\(/.test(read(f)))
  .map((f) => {
    const built = f.replace('/src/', '/dist/').replace(/\.ts$/, '.js');
    return roles.get(built) ?? fail(`${f} 가 모델을 부르는데 server/entrypoint.sh 의 역할이 아니다 — 어느 서비스인지 알 수 있게 이 검사를 고친다`);
  });
if (!callers.includes(REFERENCE) || callers.length < 2) fail(`모델을 부르는 서비스를 찾지 못했다: ${callers}`);

const dir = mkdtempSync(join(tmpdir(), 'model-env-'));
process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
// 값은 모두 가짜다. 뽑은 이름마다 표지를 넣어, `environment` 로 한쪽만 덮으면 드러나게 한다.
const dotenv = new Map([...read('.env.example').matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)].map((m) => [m[1], m[2] || (/^LIVEKIT_(BIND|UDP|TCP|NODE)_/.test(m[1]) ? '' : 'dummy')]));
for (const name of names) dotenv.set(name, `marker-${name}`);
writeFileSync(join(dir, '.env'), [...dotenv].map(([k, v]) => `${k}=${v}\n`).join(''));
for (const file of new Set(read('docker-compose.prod.yml').match(/\.env\.[a-z][a-z-]*/g))) writeFileSync(join(dir, file), '');

const production = ['docker-compose.prod.yml', 'docker-compose.live.yml', 'docker-compose.voice.yml'];
const differences = [];
for (const [label, files] of [['운영', production], ['스테이징', [...production, 'docker-compose.staging.yml']]]) {
  const args = [...files.map((f) => join(root, f)), ...process.argv.slice(2).map((f) => resolve(f))].flatMap((f) => ['-f', f]);
  const out = execFileSync('docker', ['compose', '-p', 'model-env', ...args, '--project-directory', dir, '--profile', '*', 'config', '--format', 'json'], {
    // 셸의 env 가 보간에 끼지 않게 한다.
    env: { PATH: process.env.PATH, HOME: process.env.HOME, APP_IMAGE: 'ghcr.io/example/app:test', LIVE_BIND_IP: '127.0.0.1' },
    encoding: 'utf8',
  });
  const { services } = JSON.parse(out);
  const role = (service) => service.command?.[0];
  for (const caller of callers) {
    const found = Object.entries(services).filter(([, s]) => role(s) === caller);
    if (found.length === 0) fail(`${label}: 모델을 부르는 역할 ${caller} 의 서비스가 compose 에 없다`);
    for (const [service, { environment }] of found) {
      for (const name of names) {
        if (`${service} ${name}` in EXCEPTIONS) continue;
        // 비밀값이 섞일 수 있어 이름만 찍는다.
        if (environment[name] !== services[REFERENCE].environment[name]) differences.push(`${label}: ${service} 의 ${name} 이 ${REFERENCE} 와 다르다`);
      }
    }
  }
}
if (differences.length > 0) fail(`모델 env 가 서비스마다 다르다\n  ${differences.join('\n  ')}`);
console.log(`✓ 모델 env 검사 통과 (${callers.join('·')})`);
