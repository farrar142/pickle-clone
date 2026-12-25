function ipToInt(ip: string): number {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) throw new Error(`IPv4 주소가 아니다: ${ip}`);
  return ((p[0]! << 24) | (p[1]! << 16) | (p[2]! << 8) | p[3]!) >>> 0;
}
const intToIp = (n: number): string => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

export interface Cidr {
  start: number;
  /** 마지막 주소(포함) */
  end: number;
  prefix: number;
}

export function parseCidr(cidr: string): Cidr {
  const m = /^([\d.]+)\/(\d{1,2})$/.exec(cidr);
  if (!m) throw new Error(`CIDR 이 아니다: ${cidr}`);
  const prefix = Number(m[2]);
  if (prefix < 0 || prefix > 32) throw new Error(`접두사가 범위 밖이다: ${cidr}`);
  const size = 2 ** (32 - prefix);
  const start = Math.floor(ipToInt(m[1]!) / size) * size;
  return { start, end: start + size - 1, prefix };
}

const overlaps = (a: Cidr, b: Cidr): boolean => a.start <= b.end && b.start <= a.end;

/** 풀에서 /24 하나를 고른다. 이미 쓰는 서브넷(어떤 도커 네트워크든)과 겹치지 않는 가장 앞의 것. 없으면 null. */
export function pickSubnet(pool: string, used: string[], after?: string): { subnet: string; gateway: string } | null {
  const p = parseCidr(pool);
  if (p.prefix > 24) throw new Error(`풀이 /24 보다 작다: ${pool}`);
  const usedCidrs = used.flatMap((u) => {
    try {
      return [parseCidr(u)];
    } catch {
      return []; // IPv6 등은 풀(IPv4)과 겹칠 수 없다
    }
  });
  // 방금 쓴 대역은 되도록 늦게 다시 쓴다: 앞서 준 것의 다음부터 돌며 고른다.
  const count = Math.floor((p.end - p.start + 1) / 256);
  const from = after ? Math.floor((parseCidr(after).start - p.start) / 256) + 1 : 0;
  for (let k = 0; k < count; k++) {
    const s = p.start + ((from + k) % count) * 256;
    const cand: Cidr = { start: s, end: s + 255, prefix: 24 };
    if (!usedCidrs.some((u) => overlaps(cand, u))) return { subnet: `${intToIp(s)}/24`, gateway: intToIp(s + 1) };
  }
  return null;
}
