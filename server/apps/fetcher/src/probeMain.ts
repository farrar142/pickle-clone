// node probeMain.js isolated [<서버·공유기 주소>…]  → 비밀값·IPv6 가 없고 서버 자신·사설망에 닿지 않으면 0
// node probeMain.js public <host>                    → 그 이름의 443 에 닿으면 0
import { networkInterfaces } from 'node:os';
import { blocked, gateways, hasIpv6, PRIVATE_SAMPLES, probe, secretNames } from './probe.js';

const [mode, ...args] = process.argv.slice(2);
const failures: string[] = [];

if (mode === 'isolated') {
  if (secretNames(process.env).length > 0) failures.push('비밀값으로 보이는 환경 변수가 있다');
  const interfaces = networkInterfaces();
  if (hasIpv6(interfaces)) failures.push('IPv6 가 켜져 있다');
  const targets: [string, string][] = [
    ...gateways(interfaces).map((host): [string, string] => ['망의 서버 주소', host]),
    ...args.map((host): [string, string] => ['서버·공유기 주소', host]),
    ...PRIVATE_SAMPLES.map((host): [string, string] => ['사설 대역', host]),
  ];
  const reached = await Promise.all(
    targets.flatMap(([label, host]) => [22, 80, 443].map(async (port) => (blocked(await probe(host, port, 2000)) ? undefined : `${label}의 ${port} 포트에 닿는다`))),
  );
  failures.push(...new Set(reached.filter((r) => r !== undefined)));
} else if (mode === 'public' && args[0]) {
  const result = await probe(args[0], 443, 5000);
  if (result !== 'open') failures.push(`공인 주소에 닿지 않는다(${result})`);
} else {
  failures.push('쓰는 법: probeMain.js isolated [주소…] | public <host>');
}

for (const failure of failures) console.log(failure);
process.exit(failures.length === 0 ? 0 : 1);
