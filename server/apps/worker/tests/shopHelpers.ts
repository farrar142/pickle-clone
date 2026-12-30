import type { ComputerEndpoint, Launcher } from '@pickle/computer';
import { startDevShop } from '../../api/src/dev/devShop.js';
import { launchChromium } from '../../../packages/computer/tests/chromium.js';
import { cdpBackend, LauncherComputer } from '../src/computer/launcherComputer.js';
import type { Prompt } from './computerHelpers.js';

/** 대본 모델이 직전까지의 도구 결과에서 마지막으로 본 요소의 ref 를 읽는다. */
export const lastRef = (p: Prompt, role: 'button', name: string): string => {
  const found = [...p.json.matchAll(new RegExp(`${role} [\\\\"]*${name}[\\\\"]*(?: \\[(?!ref=)[^\\]]*\\])* \\[ref=([a-z0-9]+)\\]`, 'g'))];
  const ref = found.at(-1)?.[1];
  if (!ref) throw new Error(`접근성 트리에 ${role} 「${name}」 이 없다`);
  return ref;
};
/** 첫 상품(쿠키 세트)의 「담기」. */
export const firstRef = (p: Prompt, name: string): string => new RegExp(`button [\\\\"]*${name}[\\\\"]*(?: \\[(?!ref=)[^\\]]*\\])* \\[ref=([a-z0-9]+)\\]`).exec(p.json)![1]!;

/** 새 가짜 가게 + 새 Chromium + 거기에 붙는 컴퓨터. launcher 는 이미 떠 있는 Chromium 의 주소를 돌려주는 것으로 갈음한다. */
export async function openShop(exe: string, o: { apiPort?: number; endpoint?: Partial<ComputerEndpoint> } = {}) {
  const shop = await startDevShop({ port: 0 });
  const chrome = await launchChromium(exe).catch(async (e) => {
    await shop.close();
    throw e;
  });
  const cdp = new URL(chrome.cdpUrl);
  const ep: ComputerEndpoint = { host: cdp.hostname, cdpPort: Number(cdp.port), apiPort: o.apiPort ?? 1, ...o.endpoint };
  // 답이 오면 컨테이너가 살아 있는지 list 로 확인하므로, 만든 것은 목록에 보여야 한다.
  const running = new Set<string>();
  const launcher: Launcher = {
    create: async (taskId) => (running.add(taskId), ep),
    delete: async (taskId) => void running.delete(taskId),
    list: async () => ({ containers: [...running].map((taskId) => ({ taskId, id: taskId, state: 'running', createdAt: new Date().toISOString() })), networks: [] }),
    ensureVolume: async () => {},
    removeVolume: async () => {},
  };
  return {
    url: shop.url,
    cdpUrl: chrome.cdpUrl,
    /** 지금 떠 있는 컨테이너(작업 id). */
    containers: () => [...running],
    // 가게가 loopback 에 떠 있어 그 주소만 통과시킨다.
    computer: new LauncherComputer({ launcher, backend: cdpBackend({ allow: (u) => u.startsWith(shop.url) }), waitReady: async () => {} }),
    hits: async () => (await (await fetch(`${shop.url}/__hits`)).json()) as Record<string, number>,
    close: async () => {
      await chrome.stop();
      await shop.close();
    },
  };
}
