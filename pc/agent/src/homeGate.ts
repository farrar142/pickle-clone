// 문서 요청이 나가기 전에 집 안 주소를 막는다(명세 08 §6). 이름은 PC 가 풀어 본다.
import { lookup } from 'node:dns/promises';
import { homeTarget, hostToResolve, type HomeReason } from './homeAddress.js';

export interface HomeGateOptions {
  resolve?: (host: string) => Promise<string[]>;
  /** 승인받은 주소. */
  allowed?: (url: string) => boolean;
  onHeld?: (url: string, reason: HomeReason) => void;
}

const lookupAll = async (host: string): Promise<string[]> => (await lookup(host, { all: true })).map((a) => a.address);

export function homeGate(o: HomeGateOptions = {}): (request: { url: string }) => Promise<boolean> {
  const resolve = o.resolve ?? lookupAll;
  return async ({ url }) => {
    if (o.allowed?.(url)) return true;
    const host = hostToResolve(url);
    // 풀리지 않는 이름은 크롬도 보내지 못한다.
    const reason = homeTarget(url, host ? await resolve(host).catch(() => []) : []);
    if (!reason) return true;
    o.onHeld?.(url, reason);
    return false;
  };
}
