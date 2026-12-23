/**
 * 컴퓨터 스모크(수동 워크플로·로컬): 실제 launcher 와 실제 kernel-images 컨테이너로
 * 띄우기 → CDP 연결·페이지 읽기 → 파일 쓰기·볼륨 보존 → 컴퓨터 A 에서 B 의 9222 에 못 닿음 → 비밀 환경 변수 없음 → 지우기를 본다.
 * `--egress` 면 사설·메타데이터·호스트 주소로 못 나가는지도 본다(송신 차단 규칙이 들어간 호스트에서만 통과한다).
 * 환경: LAUNCHER_URL(필수), SMOKE_CANARY(launcher 프로세스에 심어 둔 비밀 값; 컨테이너 환경에 없어야 한다).
 */
import { randomUUID } from 'node:crypto';
import { BrowserSession, HttpLauncher, KernelFs, waitForComputer, writeTaskFile, type ComputerEndpoint } from '@pickle/computer';

const egress = process.argv.includes('--egress');
const launcherUrl = process.env.LAUNCHER_URL;
if (!launcherUrl) throw new Error('LAUNCHER_URL 이 필요하다');
const canary = process.env.SMOKE_CANARY;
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

  // CDP 연결과 페이지 읽기
  const session = await BrowserSession.connect(`http://${a.host}:${a.cdpPort}`);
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
  check('컨테이너 환경에 비밀 이름이 없다', !/(API_KEY|SECRET|PASSWORD|_TOKEN)=/.test(env.stdout));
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

  // 지우면 사라지고, 사용자 볼륨의 파일은 남는다
  await launcher.delete(taskA);
  made.splice(made.indexOf(taskA), 1);
  const c = await launcher.create(taskC, userX);
  made.push(taskC);
  await waitForComputer(c);
  check('같은 사용자의 새 컴퓨터에 파일이 남아 있다(사용자 볼륨)', (await readFile(c, w.abs)) === `# 스모크 ${tag}\n`);
}

try {
  await main();
} catch (e) {
  check('스모크 진행', false, e instanceof Error ? e.message : String(e));
} finally {
  for (const t of made) await launcher.delete(t).catch((e: Error) => check(`정리 ${t}`, false, e.message));
  const after = await launcher.list().catch(() => null);
  check('끝나면 컨테이너·네트워크가 모두 지워진다', !!after && after.containers.length === 0 && after.networks.length === 0, after ? `${after.containers.length}개·${after.networks.length}개` : '목록 실패');
}
console.log(failures === 0 ? '\n스모크 통과' : `\n스모크 실패 ${failures}건`);
process.exit(failures === 0 ? 0 : 1);
