// `browser_open` 의 주소 판정(명세 08 §6 「열 때 묻는 주소」).
import { lookup } from 'node:dns/promises';
import { homeTarget, hostToResolve } from '../homeAddress.js';
import type { SiteStore } from '../state/agentState.js';
import type { AddressJudge } from './judge.js';

export interface AddressJudgeDeps {
  sites: Pick<SiteStore, 'has'>;
  resolve?: (host: string) => Promise<string[]>;
}

const lookupAll = async (host: string): Promise<string[]> => (await lookup(host, { all: true })).map((a) => a.address);

export function createAddressJudge({ sites, resolve = lookupAll }: AddressJudgeDeps): AddressJudge {
  return async ({ taskId, input }) => {
    // 읽을 수 없는 주소는 실행이 거절한다.
    if (!URL.canParse(String(input.url))) return { kind: 'run' };
    const url = new URL(String(input.url));
    if (sites.has(taskId, url.origin)) return { kind: 'run' };
    const host = hostToResolve(url.href);
    const home = homeTarget(url.href, host ? await resolve(host).catch(() => []) : []);
    return home ? { kind: 'ask', reasons: ['local_address'], folder: url.href } : { kind: 'run' };
  };
}
