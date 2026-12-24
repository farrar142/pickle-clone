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

/** 이름을 풀어 보고 집 안 주소인지 가른다. */
export async function isHome(url: string, resolve: (host: string) => Promise<string[]> = lookupAll): Promise<boolean> {
  const host = hostToResolve(url);
  return !!homeTarget(url, host ? await resolve(host).catch(() => []) : []);
}

export function createAddressJudge({ sites, resolve = lookupAll }: AddressJudgeDeps): AddressJudge {
  return async ({ taskId, input, tainted, pcRead, tabRead }) => {
    // 읽을 수 없는 주소는 실행이 거절한다.
    if (!URL.canParse(String(input.url))) return { kind: 'run' };
    const url = new URL(String(input.url));
    const home = await isHome(url.href, resolve);
    // 둘 다 켜진 일은 허락받지 않은 사이트를 열 때 묻는다.
    const reasons = [...(home ? (['local_address'] as const) : []), ...(tainted && (pcRead || tabRead) ? (['new_site'] as const) : [])].filter((r) => !sites.has(taskId, url.origin, r));
    return reasons.length ? { kind: 'ask', reasons, folder: url.href } : { kind: 'run' };
  };
}
