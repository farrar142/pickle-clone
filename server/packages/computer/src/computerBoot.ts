// 작업 컴퓨터 컨테이너를 띄우는 방식(launcher). 이미지는 그대로 두고, 브라우저의 통신이 모두 컨테이너 안의 문
// (`container/gate.cjs`)을 지나게 한 뒤 이미지의 시작 프로그램을 돌린다. 권한은 더하지 않는다.
import { readFileSync } from 'node:fs';

export const GATE_PORT = 3129;

export const gateSource = (): string => readFileSync(new URL('../container/gate.cjs', import.meta.url), 'utf8');

/** Chromium 이 loopback 까지 모두 문으로 보내게 하는 flag. */
export const gateChromiumFlags = (port: number = GATE_PORT): string[] => [
  `--proxy-server=http://127.0.0.1:${port}`,
  '--proxy-bypass-list=<-loopback>',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
];

/** 모든 통신이 문 하나를 지나므로 이미지 정책의 proxy 연결 한도(16)를 올린다. */
const POLICY = { MaxConnectionsPerProxy: 99, WebRtcIPHandling: 'disable_non_proxied_udp' };

/** 개발·스테이징의 가짜 https 서버에 닿게 하는 값(launcher 의 `DEV_COMPUTER_*`). 운영에는 없다. */
export interface DevComputerTrust {
  /** 시험 CA 의 PEM. 브라우저가 믿는다. */
  ca: string;
  /** 같은 작업 망에 붙인 시험 서버의 이름. 문이 이 이름의 443 만 바로 붙은 망 검사 없이 잇는다. */
  hosts: string[];
}

const der = (pem: string): string => pem.replace(/-----[A-Z ]+-----|\s/g, '');

/**
 * `$1` 문, `$2` 정책, `$3` flags, `$4` 문의 설정(없으면 빈 글). `/chromium/flags` 는 이미지의 기본 flags 에 덧붙는다(`CHROMIUM_FLAGS` 는 갈아치운다).
 * 문이 죽으면 브라우저는 밖으로 나가지 못하고, 다시 띄운다.
 */
const BOOT = `set -e
for d in /etc/chromium /etc/opt/chrome_for_testing; do
  mkdir -p "$d/policies/managed"
  printf %s "$2" >"$d/policies/managed/zz-pickle.json"
done
mkdir -p /chromium
printf %s "$3" >/chromium/flags
(while :; do node -e "$1" "$4" || true; sleep 1; done) &
exec /wrapper`;

/** 컨테이너의 `Entrypoint`. */
export const computerEntrypoint = (dev?: DevComputerTrust): string[] => [
  '/bin/sh',
  '-c',
  BOOT,
  'pickle',
  gateSource(),
  JSON.stringify(dev ? { ...POLICY, CACertificates: [der(dev.ca)] } : POLICY),
  JSON.stringify({ flags: gateChromiumFlags() }),
  dev ? JSON.stringify({ map: Object.fromEntries(dev.hosts.map((h) => [`${h}:443`, `${h}:443`])) }) : '',
];
