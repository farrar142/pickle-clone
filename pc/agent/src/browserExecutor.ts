// `PcRuntime` 의 실행 가운데 `browser_*`. 서버 컴퓨터와 같은 도구를 사용자 크롬의 피클 탭에 쓴다.
import type { ComputerFs } from '@pickle/computer';
import { ComputerTools } from '@pickle/computer/tools';
import type { Execute, PcExecution } from '@pickle/pc-protocol/agent';
import { homeArrival, homeGate, type HomeGateOptions } from './homeGate.js';
import type { PickleBrowser } from './pickleBrowser.js';
import type { RelayOptions } from './relay.js';
import type { SiteStore } from './state/agentState.js';

export const STOPPED_ON_PC = 'PC 에서 멈췄어요';
const REOPENED = '승인을 받아 그 주소를 새로 열었다. 누르거나 보내던 것은 전해지지 않았을 수 있으니 화면을 읽고 필요하면 다시 한다.';

export interface BrowserExecutor {
  execute: Execute;
  close(): Promise<void>;
}

const NO_FILES: ComputerFs = { exec: async () => ({ exitCode: 1, stdout: '', stderr: '' }), writeFile: async () => {} };

export function createBrowserExecutor(o: {
  connect: (relay: Pick<RelayOptions, 'gate' | 'arrived' | 'onDetached'>) => Promise<PickleBrowser>;
  home?: Omit<HomeGateOptions, 'onHeld'>;
  /** 일마다 승인받은 사이트. */
  sites?: SiteStore;
  /** 사용자가 알림 띠에서 「취소」했다. */
  onCanceled?: () => void;
}): BrowserExecutor {
  let browser: Promise<PickleBrowser> | null = null;
  let tools: { taskId: string; tools: ComputerTools } | null = null;
  let held: string | null = null;
  /** 사용자가 직접 하는 중이면 주소를 묻지 않는다. 다음 도구가 오면 끝난다. */
  let handsOn = false;
  let pageUrl: string | undefined;
  let stopRunning: (() => void) | null = null;

  const close = async (): Promise<void> => {
    const open = browser;
    browser = null;
    tools = null;
    await (await open?.catch(() => null))?.close();
  };

  const guard: HomeGateOptions = {
    ...o.home,
    allowed: (url) => handsOn || !!o.home?.allowed?.(url) || (!!tools && !!o.sites?.has(tools.taskId, new URL(url).origin)),
    // 안쪽 프레임은 말없이 막는다. 물어서 열면 주 화면이 그 주소로 바뀐다.
    onHeld: (url, _reason, frame) => {
      if (!frame) held = url;
    },
  };
  const gate = homeGate(guard);
  const arrived = homeArrival(guard);
  const onDetached = (reason: string): void => {
    if (reason !== 'canceled_by_user') return;
    stopRunning?.();
    o.onCanceled?.();
  };

  const stopped = (): PcExecution => ({ ok: false, output: { text: STOPPED_ON_PC }, tainted: true });

  return {
    async execute(call, { signal, approved }) {
      const stop = new Promise<PcExecution>((resolve) => {
        // 도는 도구를 끊는다. 다음 호출이 다시 붙는다.
        stopRunning = () => {
          resolve(stopped());
          void close().catch(() => {});
        };
      });
      const abort = (): void => stopRunning?.();
      signal.addEventListener('abort', abort, { once: true });
      const run = async (): Promise<PcExecution> => {
        browser ??= o.connect({ gate, arrived, onDetached }).catch((e: unknown) => {
          browser = null;
          throw e;
        });
        const { session, raise } = await browser;
        handsOn = call.tool === 'browser_takeover';
        if (handsOn) {
          await raise();
          return { ok: true, tainted: true, output: { text: '', ...(pageUrl ? { pageUrl } : {}) } };
        }
        if (tools?.taskId !== call.taskId) tools = { taskId: call.taskId, tools: new ComputerTools({ taskId: call.taskId, browser: session, fs: NO_FILES, outputs: { put: async () => '' } }) };
        held = null;
        if (approved) o.sites?.allow(call.taskId, new URL(approved).origin);
        const r = await tools.tools.execute(approved ? 'browser_open' : call.tool, approved ? { url: approved } : call.input, { seq: call.seq });
        if (held) return { ok: false, output: { text: `집 안 주소는 물어야 열 수 있어요: ${held}` }, tainted: true, held: { folder: held, reasons: ['local_address'] } };
        if (r.pageUrl) pageUrl = r.pageUrl;
        return {
          ok: r.ok,
          tainted: true,
          output: {
            text: approved && call.tool !== 'browser_open' ? `${REOPENED}\n${r.text}` : r.text,
            label: r.label,
            ...(r.image ? { image: { mime: r.image.mime, data: Buffer.from(r.image.data).toString('base64') } } : {}),
            ...(r.pageUrl ? { pageUrl: r.pageUrl } : {}),
            ...(r.receipts ? { receipts: r.receipts } : {}),
          },
        };
      };
      try {
        if (signal.aborted) return stopped();
        const running = run();
        running.catch(() => {});
        return await Promise.race([running, stop]);
      } finally {
        signal.removeEventListener('abort', abort);
        stopRunning = null;
      }
    },
    close,
  };
}
