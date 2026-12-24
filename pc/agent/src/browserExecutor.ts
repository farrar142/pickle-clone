// `PcRuntime` 의 실행 가운데 `browser_*`. 서버 컴퓨터와 같은 도구를 사용자 크롬의 피클 탭에 쓴다.
import { ComputerTools, type ComputerFs } from '@pickle/computer';
import type { Execute, PcExecution } from '@pickle/pc-protocol/agent';
import { homeGate, type HomeGateOptions } from './homeGate.js';
import type { PickleBrowser } from './pickleBrowser.js';
import type { RelayOptions } from './relay.js';

export const STOPPED_ON_PC = 'PC 에서 멈췄어요';

export interface BrowserExecutor {
  execute: Execute;
  close(): Promise<void>;
}

const NO_FILES: ComputerFs = { exec: async () => ({ exitCode: 1, stdout: '', stderr: '' }), writeFile: async () => {} };

export function createBrowserExecutor(o: {
  connect: (relay: Pick<RelayOptions, 'gate' | 'onDetached'>) => Promise<PickleBrowser>;
  home?: Omit<HomeGateOptions, 'onHeld'>;
  /** 사용자가 알림 띠에서 「취소」했다. */
  onCanceled?: () => void;
}): BrowserExecutor {
  let browser: Promise<PickleBrowser> | null = null;
  let tools: { taskId: string; tools: ComputerTools } | null = null;
  let held: string | null = null;
  let stopRunning: (() => void) | null = null;

  const close = async (): Promise<void> => {
    const open = browser;
    browser = null;
    tools = null;
    await (await open?.catch(() => null))?.close();
  };

  const gate = homeGate({ ...o.home, onHeld: (url) => (held = url) });
  const onDetached = (reason: string): void => {
    if (reason !== 'canceled_by_user') return;
    stopRunning?.();
    o.onCanceled?.();
  };

  const stopped = (): PcExecution => ({ ok: false, output: { text: STOPPED_ON_PC }, tainted: true });

  return {
    async execute(call, { signal }) {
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
        browser ??= o.connect({ gate, onDetached }).catch((e: unknown) => {
          browser = null;
          throw e;
        });
        const { session } = await browser;
        if (tools?.taskId !== call.taskId) tools = { taskId: call.taskId, tools: new ComputerTools({ taskId: call.taskId, browser: session, fs: NO_FILES, outputs: { put: async () => '' } }) };
        held = null;
        const r = await tools.tools.execute(call.tool, call.input, { seq: call.seq });
        if (held) return { ok: false, output: { text: `집 안 주소는 아직 열 수 없어요: ${held}`, label: r.label }, tainted: true };
        return {
          ok: r.ok,
          tainted: true,
          output: {
            text: r.text,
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
