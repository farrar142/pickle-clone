import type { PcCall } from '@pickle/pc-protocol';
import { describe, expect, it } from 'vitest';
import { createBrowserExecutor, STOPPED_ON_PC } from '../src/browserExecutor.js';
import type { PickleBrowser } from '../src/pickleBrowser.js';
import type { RelayOptions } from '../src/relay.js';

/** 답하지 않는 브라우저: 멈추기 전까지 도는 도구. */
function hanging() {
  let relay!: Pick<RelayOptions, 'gate' | 'onDetached'>;
  let closed = 0;
  let canceled = 0;
  const session = new Proxy({}, { get: (_, key) => (key === 'then' ? undefined : () => new Promise(() => {})) }) as PickleBrowser['session'];
  const executor = createBrowserExecutor({
    connect: async (o) => {
      relay = o;
      return { session, close: async () => void closed++ };
    },
    onCanceled: () => canceled++,
  });
  const call = { taskId: 't', seq: 1, tool: 'browser_read', input: {} } as unknown as PcCall;
  return { executor, call, detach: (reason: string) => relay.onDetached!(reason), counts: () => ({ closed, canceled }) };
}

describe('브라우저 실행', () => {
  it('알림 띠에서 「취소」하면 도는 도구가 「PC 에서 멈췄어요」로 끝난다', async () => {
    const h = hanging();
    const result = h.executor.execute(h.call, { signal: new AbortController().signal, tainted: false });
    await new Promise((resolve) => setImmediate(resolve));
    h.detach('canceled_by_user');
    expect(await result).toMatchObject({ ok: false, output: { text: STOPPED_ON_PC } });
    expect(h.counts()).toEqual({ closed: 1, canceled: 1 });
  });

  it('멈추기 신호로도 끝난다', async () => {
    const h = hanging();
    const abort = new AbortController();
    const result = h.executor.execute(h.call, { signal: abort.signal, tainted: false });
    abort.abort();
    expect(await result).toMatchObject({ ok: false, output: { text: STOPPED_ON_PC } });
  });
});
