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

/**
 * `$1` 문, `$2` 정책, `$3` flags. `/chromium/flags` 는 이미지의 기본 flags 에 덧붙는다(`CHROMIUM_FLAGS` 는 갈아치운다).
 * 문이 죽으면 브라우저는 밖으로 나가지 못하고, 다시 띄운다.
 */
const BOOT = `set -e
for d in /etc/chromium /etc/opt/chrome_for_testing; do
  mkdir -p "$d/policies/managed"
  printf %s "$2" >"$d/policies/managed/zz-pickle.json"
done
mkdir -p /chromium
printf %s "$3" >/chromium/flags
(while :; do node -e "$1" || true; sleep 1; done) &
exec /wrapper`;

/** 컨테이너의 `Entrypoint`. */
export const computerEntrypoint = (): string[] => ['/bin/sh', '-c', BOOT, 'pickle', gateSource(), JSON.stringify(POLICY), JSON.stringify({ flags: gateChromiumFlags() })];
