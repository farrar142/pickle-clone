// 집 안 주소를 가르는 순수 함수(명세 08 §6 「열 때 묻는 주소」). 이름 풀이는 부르는 쪽이 해서 넘긴다.
import { BlockList, isIP } from 'node:net';

const HOME = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16], ['100.64.0.0', 10]] as const) HOME.addSubnet(net, bits, 'ipv4'); // leak-guard:allow 표준 대역(RFC 6598)
for (const [net, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10]] as const) HOME.addSubnet(net, bits, 'ipv6');

const bare = (host: string): string => host.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();

/** IPv6 글자를 16비트 여덟 칸으로. */
function groups(address: string): number[] {
  const dotted = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(address);
  const text = dotted ? address.slice(0, dotted.index) + [0, 2].map((i) => ((Number(dotted[i + 1]) << 8) | Number(dotted[i + 2])).toString(16)).join(':') : address;
  const [head = '', tail] = text.split('::');
  const parse = (part: string): number[] => (part ? part.split(':').map((h) => parseInt(h, 16)) : []);
  const left = parse(head);
  const right = parse(tail ?? '');
  return [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
}

/** IPv4 를 품은 IPv6(mapped·compatible·NAT64·6to4)이면 그 IPv4. */
function embedded(address: string): string | null {
  const g = groups(address);
  const v4 = (high: number, low: number): string => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  const zeros = (from: number, to: number): boolean => g.slice(from, to).every((x) => x === 0);
  if (zeros(0, 5) && g[5] === 0xffff) return v4(g[6]!, g[7]!);
  if (zeros(0, 6) && g[6] !== 0) return v4(g[6]!, g[7]!);
  if (g[0] === 0x64 && g[1] === 0xff9b) return v4(g[6]!, g[7]!);
  if (g[0] === 0x2002) return v4(g[1]!, g[2]!);
  return null;
}

export function isHomeAddress(address: string): boolean {
  const a = bare(address).split('%')[0]!;
  if (isIP(a) === 4) return HOME.check(a, 'ipv4');
  if (isIP(a) !== 6) return false;
  if (HOME.check(a, 'ipv6')) return true;
  const inner = embedded(a);
  return inner !== null && HOME.check(inner, 'ipv4');
}

/** `localhost`·`*.localhost`·`*.local`·점 없는 이름. */
export function isHomeName(host: string): boolean {
  const h = bare(host);
  return h !== '' && !isIP(h) && (!h.includes('.') || h.endsWith('.localhost') || h.endsWith('.local'));
}

/** 이름 풀이를 해야 하는 호스트. 주소 글자와 집 안 이름은 풀지 않아도 안다. */
export function hostToResolve(url: string): string | null {
  const u = webUrl(url);
  if (!u) return null;
  const host = bare(u.hostname);
  return isIP(host) || isHomeName(host) ? null : host;
}

/** 주소는 표준 URL 해석기로 정리한 뒤 본다(`0x7f.1`·`2130706433` 도 `127.0.0.1` 이 된다). */
function webUrl(url: string): URL | null {
  try {
    const u = new URL(url);
    return /^(https?|wss?):$/.test(u.protocol) ? u : null;
  } catch {
    return null;
  }
}

export type HomeReason = 'name' | 'address' | 'resolved';

/** 집 안으로 가는 주소면 까닭을, 아니면 null. `resolved` 는 `hostToResolve` 를 풀어 본 주소 전부. */
export function homeTarget(url: string, resolved: readonly string[] = []): HomeReason | null {
  const u = webUrl(url);
  if (!u) return null;
  const host = bare(u.hostname);
  if (isHomeName(host)) return 'name';
  if (isHomeAddress(host)) return 'address';
  return resolved.some(isHomeAddress) ? 'resolved' : null;
}
