// 배포 확인(deploy/check-automations.sh)이 fetcher 컨테이너 안에서 망을 두드려 본다. 주소는 출력에 싣지 않는다.
import { connect } from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';

export type ProbeResult = 'open' | 'refused' | 'timeout' | 'unreachable' | 'dns';
type Interfaces = NodeJS.Dict<NetworkInterfaceInfo[]>;

export function probe(host: string, port: number, timeoutMs: number): Promise<ProbeResult> {
  return new Promise((resolve) => {
    const socket = connect({ host, port, family: 4 });
    const done = (result: ProbeResult) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs, () => done('timeout'));
    socket.once('connect', () => done('open'));
    socket.once('error', (e: NodeJS.ErrnoException) =>
      done(e.code === 'ECONNREFUSED' ? 'refused' : e.code === 'ENOTFOUND' || e.code === 'EAI_AGAIN' ? 'dns' : 'unreachable'),
    );
  });
}

/** 답이 돌아오면(열림·거절) 닿은 것이다. 방화벽은 말없이 버린다. */
export const blocked = (result: ProbeResult) => result === 'timeout' || result === 'unreachable';

const outside = (interfaces: Interfaces) => Object.values(interfaces).flatMap((list) => list ?? []).filter(({ internal }) => !internal);

/** 붙어 있는 망마다 서버 자신의 주소(망의 첫 주소). */
export function gateways(interfaces: Interfaces): string[] {
  return outside(interfaces)
    .filter((i) => i.family === 'IPv4')
    .map((i) => {
      const mask = i.netmask.split('.').map(Number);
      const net = i.address.split('.').map((part, n) => Number(part) & mask[n]!);
      net[3]! += 1;
      return net.join('.');
    });
}

export const hasIpv6 = (interfaces: Interfaces) => outside(interfaces).some((i) => i.family === 'IPv6');

const SECRET = /KEY|SECRET|TOKEN|PASSWORD|DATABASE|REDIS|MINIO|^DB_/;
export const secretNames = (env: NodeJS.ProcessEnv) => Object.entries(env).filter(([name, value]) => value && SECRET.test(name)).map(([name]) => name);

/** 사설·링크 로컬·CGNAT 의 표본 주소. */
export const PRIVATE_SAMPLES = ['10.255.255.254', '172.31.255.254', '192.168.255.254', '100.127.255.254', '169.254.169.254']; // leak-guard:allow (예약 대역의 표본)
