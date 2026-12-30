// 지운 컴퓨터의 주소에 다시 붙지 않는다(명세 11 §9). 주소를 이어받은 컴퓨터는 진짜 Chromium 과 가짜 파일 API.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ComputerEndpoint, Launcher } from '@pickle/computer';
import { findChromium, launchChromium, type RunningChromium } from '../../../../packages/computer/tests/chromium.js';
import { cdpBackend, LauncherComputer } from '../../src/computer/launcherComputer.js';

const exe = findChromium();
const PAGE = 'data:text/html,<title>next</title>';

describe.skipIf(!exe)('지운 컴퓨터에 다시 붙지 않는다', () => {
  let chrome: RunningChromium;
  let ep: ComputerEndpoint;
  let apiHits = 0;
  const api = createServer((req, res) => {
    apiHits++;
    req.resume();
    res.writeHead(201).end();
  });

  /** 지금 그 주소에 떠 있는 컨테이너. */
  let at = 'mine';
  const launcher: Launcher = {
    create: async () => ((at = 'mine'), ep),
    delete: async () => {},
    list: async () => ({ containers: [{ taskId: at === 'mine' ? 'task-a' : 'task-b', id: at, state: 'running', createdAt: new Date().toISOString() }], networks: [] }),
    ensureVolume: async () => {},
    removeVolume: async () => {},
  };
  const open = (waitReady = async () => {}) => new LauncherComputer({ launcher, backend: cdpBackend(), waitReady }).open({ taskId: 'task-a', userId: 'u' });

  /** 그 주소의 브라우저에 보이는 탭 주소들. */
  async function pages() {
    const targets = (await (await fetch(`${chrome.cdpUrl}/json/list`)).json()) as Array<{ type: string; url: string }>;
    return targets.filter((x) => x.type === 'page').map((x) => x.url).sort();
  }

  beforeAll(async () => {
    chrome = await launchChromium(exe!);
    await fetch(`${chrome.cdpUrl}/json/new?${encodeURIComponent(PAGE)}`, { method: 'PUT' });
    await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
    const cdp = new URL(chrome.cdpUrl);
    ep = { host: cdp.hostname, cdpPort: Number(cdp.port), apiPort: (api.address() as AddressInfo).port };
  });
  afterAll(async () => {
    api.close();
    await chrome?.stop();
  });

  it('붙기 전에 지워졌으면 붙지 않고, 붙은 뒤에 지워졌으면 아무것도 보내지 않는다', async () => {
    await expect(open(async () => void (at = 'next'))).rejects.toThrow();

    const before = await pages();
    const session = await open();
    at = 'next';
    const done = await session.run('file_write', { path: 'a.txt', content: '내용' }, { seq: 1 }).catch(() => ({ ok: false }));
    await session.close();
    expect([done.ok, apiHits]).toEqual([false, 0]);
    expect(await pages()).toEqual(before);
    expect(before).toContain(PAGE);
  });
});
