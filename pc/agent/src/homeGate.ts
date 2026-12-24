// 문서 요청이 나가기 전에 집 안 주소를 막는다(명세 08 §6). 이름은 PC 가 풀어 본다.
import { lookup } from 'node:dns/promises';
import { homeTarget, hostToResolve, isHomeAddress, type HomeReason } from './homeAddress.js';

export interface HomeGateOptions {
  resolve?: (host: string) => Promise<string[]>;
  /** 승인받은 주소. */
  allowed?: (url: string) => boolean;
  /** `frame`: 주 화면이 아니라 안쪽 프레임의 요청이다. */
  onHeld?: (url: string, reason: HomeReason, frame: boolean) => void;
}

const lookupAll = async (host: string): Promise<string[]> => (await lookup(host, { all: true })).map((a) => a.address);

export function homeGate(o: HomeGateOptions = {}): (request: { url: string; frame?: boolean }) => Promise<boolean> {
  const resolve = o.resolve ?? lookupAll;
  return async ({ url, frame = false }) => {
    if (o.allowed?.(url)) return true;
    const host = hostToResolve(url);
    // 풀리지 않는 이름은 크롬도 보내지 못한다.
    const reason = homeTarget(url, host ? await resolve(host).catch(() => []) : []);
    if (!reason) return true;
    o.onHeld?.(url, reason, frame);
    return false;
  };
}

export interface Arrival {
  url: string;
  /** 크롬이 실제로 접속한 주소와 포트. */
  address?: string;
  port?: number;
  frame?: boolean;
}

/**
 * 답이 온 뒤 실제 접속 주소를 본다. 이름 풀이와 크롬의 접속 사이에 답이 바뀌는 것을 잡는다.
 * 접속한 포트가 주소의 포트와 다르면 프록시의 주소이므로 보지 않는다(이름 풀이만 본다).
 */
export function homeArrival(o: Pick<HomeGateOptions, 'allowed' | 'onHeld'> = {}): (arrival: Arrival) => boolean {
  return ({ url, address, port, frame = false }) => {
    if (!address || !isHomeAddress(address) || o.allowed?.(url)) return true;
    const u = new URL(url);
    if (port !== Number(u.port || (u.protocol === 'https:' ? 443 : 80))) return true;
    o.onHeld?.(url, 'resolved', frame);
    return false;
  };
}
