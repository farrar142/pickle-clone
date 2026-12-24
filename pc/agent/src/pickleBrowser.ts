import { BrowserSession, type BrowserOptions } from '@pickle/computer';
import type { Bridge } from './bridge.js';
import { startRelay, type RelayOptions } from './relay.js';

/** 크롬을 연 뒤 확장이 붙기를 기다리는 한도. */
export const EXTENSION_WAIT_MS = 20_000;

export interface PickleBrowser {
  session: BrowserSession;
  close(): Promise<void>;
}

/** 확장이 붙기를 기다려 중계를 열고, 서버 컴퓨터와 같은 `BrowserSession` 을 붙인다. */
export async function connectPickleBrowser(
  bridge: Bridge,
  o: { timeoutMs?: number; relay?: Omit<RelayOptions, 'userAgent'>; browser?: BrowserOptions } = {},
): Promise<PickleBrowser> {
  const { userAgent } = await bridge.connected(o.timeoutMs ?? EXTENSION_WAIT_MS);
  const relay = await startRelay(bridge.link, { ...o.relay, userAgent });
  try {
    const session = await BrowserSession.connect(relay.url, o.browser);
    return {
      session,
      async close() {
        await session.close();
        await relay.close();
      },
    };
  } catch (e) {
    await relay.close();
    throw e;
  }
}
