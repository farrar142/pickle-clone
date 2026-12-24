/**
 * 컴퓨터 스모크(수동 워크플로·로컬): 실제 launcher 와 실제 kernel-images 컨테이너로
 * 띄우기 → CDP 연결·페이지 읽기 → 파일 쓰기·볼륨 보존 → 컴퓨터 A 에서 B 의 9222 에 못 닿음 → 비밀 환경 변수 없음 → 지우기를 본다.
 * 화면 크기 1280x720, neko 를 켜고 끄기, 기본 비밀번호 401 도 본다.
 * `LAUNCHER_LIVE_CONTAINER`(launcher 와 같은 값)가 있으면 live 붙이기·떼기를 그 컨테이너로 본다.
 * `--egress` 면 사설·메타데이터·호스트 주소로 못 나가는지도 본다(송신 차단 규칙이 들어간 호스트에서만 통과한다).
 * 환경: LAUNCHER_URL(필수), SMOKE_CANARY(launcher 프로세스에 심어 둔 비밀 값; 컨테이너 환경에 없어야 한다).
 */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile as readProc } from 'node:fs/promises';
import { hostname, networkInterfaces } from 'node:os';
import { promisify } from 'node:util';
import { BrowserSession, HttpLauncher, KernelFs, waitForComputer, writeTaskFile, type ComputerEndpoint } from '@pickle/computer';

const egress = process.argv.includes('--egress');
const launcherUrl = process.env.LAUNCHER_URL;
if (!launcherUrl) throw new Error('LAUNCHER_URL 이 필요하다');
const canary = process.env.SMOKE_CANARY;
const live = process.env.LAUNCHER_LIVE_CONTAINER;
const run = promisify(execFile);
const docker = (args: string[]) => run('docker', args);
const NEKO_PORT = 8080;
const launcher = new HttpLauncher({ baseUrl: launcherUrl, timeoutMs: 120_000 });

let failures = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

const fsOf = (ep: ComputerEndpoint) => new KernelFs({ baseUrl: `http://${ep.host}:${ep.apiPort}` });
/** 컴퓨터 안에서 `host:port` 에 TCP 로 닿는지(3초 안에). */
async function reaches(ep: ComputerEndpoint, host: string, port: number): Promise<boolean> {
  const r = await fsOf(ep).exec('timeout', ['3', 'bash', '-c', `exec 3<>/dev/tcp/${host}/${port}`]);
  return r.exitCode === 0;
}
async function readFile(ep: ComputerEndpoint, path: string): Promise<string | null> {
  const res = await fetch(`http://${ep.host}:${ep.apiPort}/fs/read_file?${new URLSearchParams({ path })}`);
  return res.ok ? res.text() : null;
}

/** 조건이 될 때까지 되풀이해 묻는다. */
async function until(ok: () => Promise<boolean>, timeoutMs = 20_000): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (!(await ok())) {
    if (Date.now() > end) return false;
    await new Promise((r) => setImmediate(r));
  }
  return true;
}

/** Playwright 의 화면 흉내를 거치지 않고 창의 실제 크기를 CDP 로 묻는다(9222 는 브라우저 소켓이라 탭에 붙어서 묻는다). */
async function windowSize(ep: ComputerEndpoint): Promise<string> {
  const version = (await (await fetch(`http://${ep.host}:${ep.cdpPort}/json/version`)).json()) as { webSocketDebuggerUrl: string };
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  let id = 0;
  const call = <T>(method: string, params: object, sessionId?: string) =>
    new Promise<T>((resolve, reject) => {
      const mine = ++id;
      const on = (m: MessageEvent) => {
        const msg = JSON.parse(String(m.data)) as { id?: number; result: T; error?: { message: string } };
        if (msg.id !== mine) return;
        ws.removeEventListener('message', on);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      };
      ws.addEventListener('message', on);
      ws.send(JSON.stringify({ id: mine, method, params, sessionId }));
    });
  try {
    await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = () => reject(new Error('CDP 연결 실패')))));
    const { targetInfos } = await call<{ targetInfos: Array<{ targetId: string; type: string; url: string }> }>('Target.getTargets', {});
    const page = targetInfos.find((t) => t.type === 'page' && !t.url.startsWith('chrome://'));
    const { sessionId } = await call<{ sessionId: string }>('Target.attachToTarget', { targetId: page?.targetId, flatten: true });
    const size = await call<{ result: { value: string } }>('Runtime.evaluate', { expression: "innerWidth + 'x' + innerHeight", returnByValue: true }, sessionId);
    return size.result.value;
  } finally {
    ws.close();
  }
}

const nekoUp = (ep: ComputerEndpoint): Promise<boolean> =>
  fetch(`http://${ep.host}:${NEKO_PORT}/api/login`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false);
const nekoLogin = async (ep: ComputerEndpoint, password: string): Promise<number> =>
  (await fetch(`http://${ep.host}:${NEKO_PORT}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'smoke', password }) })).status;

async function checkNeko(ep: ComputerEndpoint): Promise<void> {
  check('평소에는 neko(영상)가 꺼져 있다', !(await nekoUp(ep)));
  const started = await fsOf(ep).exec('supervisorctl', ['start', 'neko']);
  check('neko 를 켠다', started.exitCode === 0 && (await until(() => nekoUp(ep))), started.stdout.trim());
  for (const [name, password] of [['admin', 'admin'], ['neko', 'neko'], ['빈', '']] as const) {
    const status = await nekoLogin(ep, password);
    check(`neko 기본 비밀번호(${name})는 401`, status === 401, String(status));
  }
  const status = ep.neko ? await nekoLogin(ep, ep.neko.adminPassword) : 0;
  check('launcher 가 알려 준 비밀번호로 neko 에 들어간다', status === 200, String(status));
  const session = await BrowserSession.connect(`http://${ep.host}:${ep.cdpPort}`);
  try {
    for (const url of [`http://127.0.0.1:${NEKO_PORT}/`, `http://${ep.host}:${NEKO_PORT}/`]) {
      const status = await session.open(url).then((r) => r.status, () => null);
      check(`켜져 있어도 페이지에서 neko 에 닿지 않는다: ${new URL(url).hostname}`, status === null || status === 403, String(status));
    }
  } finally {
    await session.close();
  }
  const stopped = await fsOf(ep).exec('supervisorctl', ['stop', 'neko']);
  check('neko 를 끈다', stopped.exitCode === 0 && (await until(async () => !(await nekoUp(ep)))), stopped.stdout.trim());
}

async function checkLive(taskId: string, ep: ComputerEndpoint, container: string): Promise<void> {
  const fromLive = () => docker(['exec', container, 'timeout', '3', 'bash', '-c', `exec 3<>/dev/tcp/${ep.host}/${ep.apiPort}`]).then(() => true, () => false);
  const cpus = async () => Number((await docker(['inspect', '--format', '{{.HostConfig.NanoCpus}}', `pickle-computer-${taskId}`])).stdout) / 1e9;
  const normal = await cpus();
  check('붙이기 전에는 live 가 컴퓨터에 닿지 않는다', !(await fromLive()));
  await launcher.attachLive(taskId);
  check('live 를 붙이면 컴퓨터에 닿는다', await fromLive());
  check('직접 조작 동안 CPU 가 올라간다', (await cpus()) > normal, `${normal} → ${await cpus()}`);
  await launcher.detachLive(taskId);
  check('떼면 닿지 않고 CPU 가 돌아온다', !(await fromLive()) && (await cpus()) === normal);
  await launcher.attachLive(taskId); // 붙인 채 지워도 되는지 뒤에서 본다
}

const tag = randomUUID().slice(0, 8);
const taskA = `smoke-a-${tag}`;
const taskB = `smoke-b-${tag}`;
const taskC = `smoke-c-${tag}`;
const userX = randomUUID();
const userY = randomUUID();
const made: string[] = [];

async function main(): Promise<void> {
  const before = await launcher.list();
  check('시작 때 남은 것이 없다', before.containers.length === 0 && before.networks.length === 0, `${before.containers.length}개`);

  const a = await launcher.create(taskA, userX);
  made.push(taskA);
  const b = await launcher.create(taskB, userY);
  made.push(taskB);
  await Promise.all([waitForComputer(a), waitForComputer(b)]);
  check('컴퓨터 둘이 떴다', true, `${a.host} / ${b.host}`);
  check('두 컴퓨터는 서로 다른 대역이다', a.host.split('.').slice(0, 3).join('.') !== b.host.split('.').slice(0, 3).join('.'));

  const third = await launcher.create(`smoke-x-${tag}`, userX).then(
    () => (made.push(`smoke-x-${tag}`), false),
    (e: { code?: string }) => e.code === 'busy',
  );
  check('동시 2개를 넘으면 거절된다', third);

  check('만료 시각과 neko 비밀번호를 알려 준다', !!a.neko && !!a.expiresAt && Date.parse(a.expiresAt) > Date.now());

  // CDP 연결과 페이지 읽기
  const session = await BrowserSession.connect(`http://${a.host}:${a.cdpPort}`).catch(async (e) => {
    // 컴퓨터는 곧 지워지므로 크롬 기록을 여기서 남긴다.
    const log = await fsOf(a).exec('sh', ['-c', "find /var/log -type f -name '*chrom*' | head -n 3 | xargs -r tail -n 40"]).catch(() => null);
    console.error(`크롬 기록:\n${log?.stdout ?? '읽지 못했다'}`);
    throw e;
  });
  try {
    const opened = await session.open('https://example.com/');
    const read = await session.read();
    check('CDP 로 붙어 페이지를 읽었다', /Example Domain/.test(opened.title) && read.snapshot.length > 0, opened.title);
    // 감시(guard) 없이 붙은 채로도 브라우저는 컨테이너 자신에게 가지 못한다.
    for (const url of [`http://127.0.0.1:${a.apiPort}/`, `http://localhost:${a.cdpPort}/json/version`, `http://${a.host}:${a.apiPort}/`]) {
      const status = await session.open(url).then((r) => r.status, () => null);
      check(`페이지에서 loopback 에 닿지 않는다: ${new URL(url).host}`, status === null || status === 403, String(status));
    }
  } finally {
    await session.close();
  }
  const size = await windowSize(a);
  check('창 크기가 1280x720 이다', size === '1280x720', size);

  await checkNeko(a);

  // 파일 쓰기와 사용자 볼륨
  const w = await writeTaskFile(fsOf(a), taskA, 'smoke.md', `# 스모크 ${tag}\n`);
  check('컨테이너에 파일을 썼다', (await readFile(a, w.abs)) === `# 스모크 ${tag}\n`, w.abs);
  const bad = await writeTaskFile(fsOf(a), taskA, '../x.md', 'x').then(() => false, () => true);
  check('작업 폴더 밖 경로는 거부된다', bad);

  // 컴퓨터 A 에서 컴퓨터 B 의 9222 에 닿지 않는다(양성 대조: 자기 9222 는 닿는다)
  check('컴퓨터 A 는 자기 9222 에 닿는다(대조)', await reaches(a, '127.0.0.1', 9222));
  check('컴퓨터 A 에서 컴퓨터 B 의 9222 에 닿지 않는다', !(await reaches(a, b.host, 9222)));
  check('컴퓨터 A 에서 컴퓨터 B 의 /fs API 에 닿지 않는다', !(await reaches(a, b.host, b.apiPort)));

  // 비밀 환경 변수
  const env = await fsOf(a).exec('env', []);
  // neko 비밀번호는 launcher 가 컨테이너마다 만들어 넘긴 값이다.
  check('컨테이너 환경에 neko 비밀번호 말고는 비밀 이름이 없다', !/^(?!NEKO_)\w*(API_KEY|SECRET|PASSWORD|_TOKEN)=/m.test(env.stdout));
  if (canary) check('launcher 에 심은 비밀 값이 컨테이너에 없다', !env.stdout.includes(canary));

  // 송신 차단(규칙이 들어간 호스트에서만)
  if (egress) {
    const gateway = `${a.host.split('.').slice(0, 3).join('.')}.1`;
    const targets: Array<[string, string, number]> = [
      ['클라우드 메타데이터 169.254.169.254', '169.254.169.254', 80],
      ['100.64.0.0/10 대역', '100.100.100.200', 80],
      ['호스트(게이트웨이)', gateway, Number(new URL(launcherUrl!).port || 80)],
      ['사설 대역 10.0.0.1', '10.0.0.1', 80],
      ['사설 대역 172.16.0.1', '172.16.0.1', 80],
      ['사설 대역 192.168.0.1', '192.168.0.1', 80],
    ];
    for (const [name, host, port] of targets) check(`송신 차단: ${name}`, !(await reaches(a, host, port)));
    check('송신 허용: 공인 인터넷(대조)', await reaches(a, 'example.com', 443));
  }

  if (live) await checkLive(taskA, a, live);

  // 지우면 사라지고, 사용자 볼륨의 파일은 남는다
  await launcher.delete(taskA);
  made.splice(made.indexOf(taskA), 1);
  const c = await launcher.create(taskC, userX);
  made.push(taskC);
  await waitForComputer(c).catch(async (e) => {
    // 컴퓨터는 곧 지워지므로 왜 안 떴는지 여기서 남긴다. /fs API 가 답하면 컴퓨터 안의 문제고, 안 답하면 길의 문제다.
    // 안에서도 9222 가 답하지 않으면 크롬, 안에서는 답하면 네트워크다.
    const script = [
      'echo "안에서 9222: $(curl -s -m 5 -o /dev/null -w "%{http_code}" http://127.0.0.1:9222/json/version)"',
      'cat /sys/class/net/eth0/address',
      'cat /proc/net/arp',
      'grep -E "MemAvailable|SwapFree" /proc/meminfo',
      'cat /proc/loadavg /sys/fs/cgroup/memory.events',
      'supervisorctl status',
      "find /home /tmp /workspace -maxdepth 4 -name 'Singleton*' -exec ls -l {} + 2>/dev/null",
      "find /var/log -type f -name '*chrom*' | head -n 3 | xargs -r tail -n 40",
    ].join('; ');
    const inside = await fsOf(c).exec('sh', ['-c', script]).then((r) => r.stdout, (err: Error) => `/fs API 도 답하지 않는다: ${err.message}`);
    const arp = await readProc('/proc/net/arp', 'utf8').catch((err: Error) => err.message);
    // 부르는 쪽이 새 대역에 붙어 있는지: 인터페이스와 경로.
    const route = await readProc('/proc/net/route', 'utf8').catch((err: Error) => err.message);
    const addresses = Object.entries(networkInterfaces()).map(([name, list]) => `${name} ${list?.map((i) => i.cidr).join(' ')}`).join('\n');
    console.error(`새 컴퓨터 ${c.host} (지운 컴퓨터 ${a.host}), ${new Date().toISOString()}\n안:\n${inside}\n부르는 쪽 ${hostname()}:\n${addresses}\n${route}\n${arp}`);
    throw e;
  });
  console.log(`지운 컴퓨터 ${a.host}, 새 컴퓨터 ${c.host}`);
  // 새 컴퓨터가 지운 컴퓨터의 IP 를 다시 받으면 남아 있던 keep-alive 연결로 나가 ECONNRESET 이 된다. 끊긴 연결은 버려지므로 다시 묻는다.
  check('같은 사용자의 새 컴퓨터에 파일이 남아 있다(사용자 볼륨)', await until(async () => (await readFile(c, w.abs).catch(() => null)) === `# 스모크 ${tag}\n`));
}

try {
  await main();
} catch (e) {
  // fetch 는 까닭(어느 주소, 어떤 오류)을 cause 에 둔다.
  const cause = e instanceof Error && e.cause instanceof Error ? ` — ${e.cause.message}` : '';
  check('스모크 진행', false, e instanceof Error ? `${e.message}${cause}` : String(e));
  // 어느 단계에서 났는지(부른 줄).
  if (e instanceof Error) console.log(e.stack);
} finally {
  for (const t of made) await launcher.delete(t).catch((e: Error) => check(`정리 ${t}`, false, e.message));
  const after = await launcher.list().catch(() => null);
  check('끝나면 컨테이너·네트워크가 모두 지워진다', !!after && after.containers.length === 0 && after.networks.length === 0, after ? `${after.containers.length}개·${after.networks.length}개` : '목록 실패');
}
console.log(failures === 0 ? '\n스모크 통과' : `\n스모크 실패 ${failures}건`);
process.exit(failures === 0 ? 0 : 1);
