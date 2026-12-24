import { mkdtempSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newBridgeConfig, startBridge, type Bridge, type BridgeConfig } from '../src/bridge.js';
import { frame, frameReader, PART_CHARS, split } from '../src/framing.js';
import { extensionId } from '../src/nativeHost.js';

describe('pipe', () => {
  let dir: string;
  let config: BridgeConfig;
  let bridge: Bridge;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pickle-t-'));
    config = newBridgeConfig(dir);
    bridge = await startBridge(config);
  });
  afterEach(async () => {
    await bridge.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const dial = (first: string): Promise<'closed' | 'open'> =>
    new Promise((resolve) => {
      const s = connect(config.pipe, () => s.write(`${first}\n{"type":"hello","userAgent":"x"}\n`));
      s.on('error', () => resolve('closed'));
      s.on('close', () => resolve('closed'));
      void bridge.connected(1000).then(
        () => resolve('open'),
        () => {},
      );
    });

  it('첫 줄이 토큰이 아니면 끊고 인사를 듣지 않는다', async () => {
    expect(await dial('wrong-token')).toBe('closed');
  });

  it('토큰을 먼저 보내면 듣는다', async () => {
    expect(await dial(config.token)).toBe('open');
  });

  /** 인사한 확장 하나. 다리가 보낸 것을 모은다. */
  const extension = (profile?: string) => {
    const s = connect(config.pipe, () => s.write(`${config.token}\n${JSON.stringify({ type: 'hello', userAgent: 'x', profile })}\n`));
    const got: Array<{ id: number; op: string }> = [];
    let arrived = (): void => {};
    s.on('data', (d) => {
      for (const line of String(d).split('\n').filter(Boolean)) got.push(JSON.parse(line));
      arrived();
    });
    s.on('error', () => {});
    const next = () => new Promise<void>((r) => (arrived = r));
    const closed = new Promise<void>((r) => s.once('close', () => r()));
    return { s, got, next, closed };
  };

  it('다른 프로필은 먼저 붙은 쪽이 있으면 듣지 않고, 그쪽이 끊기면 다시 붙게 한다', async () => {
    const first = extension('a');
    await bridge.connected(1000);
    const second = extension('b');
    await second.next();
    expect(second.got).toEqual([{ id: 0, op: 'refused' }]);
    // 요청은 먼저 붙은 쪽에 간다.
    void bridge.link.request('send', {}).catch(() => {});
    await first.next();
    expect(first.got.at(-1)?.op).toBe('send');
    expect(second.got).toHaveLength(1);
    first.s.destroy();
    await second.closed;
  });

  it.each([
    ['같은 프로필', 'a', 'a'],
    ['프로필을 알리지 않는 옛 확장', undefined, undefined],
  ])('%s은 새 연결이 앞선 것을 대신한다', async (_, a, b) => {
    const first = extension(a);
    await bridge.connected(1000);
    extension(b);
    await first.closed;
  });

  it('답과 그 뒤의 이벤트가 한 덩어리로 와도 답을 이어받는 쪽이 이벤트보다 먼저 돈다', async () => {
    const got: string[] = [];
    let both!: () => void;
    const done = new Promise<void>((r) => (both = r));
    const note = (what: string): void => void (got.push(what) === 2 && both());
    bridge.link.onEvent((e) => note(e.type));
    const s = connect(config.pipe, () => s.write(`${config.token}\n{"type":"hello","userAgent":"x"}\n`));
    await bridge.connected(1000);
    s.once('data', () => s.write('{"id":1,"result":{}}\n{"type":"event","tabId":1,"method":"Page.lifecycleEvent","params":{}}\n'));
    // 중계처럼 답을 한 번 더 이어받아 넘긴다.
    void (async () => await bridge.link.request('send', {}))().then(() => note('답'));
    await done;
    expect(got).toEqual(['답', 'event']);
    s.destroy();
  });

  it('확장이 없으면 요청은 실패하고 기다림은 안내 글로 끝난다', async () => {
    await expect(bridge.link.request('send', {})).rejects.toThrow('붙어 있지 않다');
    await expect(bridge.connected(1)).rejects.toThrow('크롬과 피클 확장을 확인해 주세요');
  });
});

describe('native messaging', () => {
  it('길이 머리를 나뉘어 와도 다시 잇는다', () => {
    const got: string[] = [];
    const read = frameReader((j) => got.push(j));
    for (const b of Buffer.concat([frame('{"a":"가"}'), frame('{}')])) read(Buffer.from([b]));
    expect(got).toEqual(['{"a":"가"}', '{}']);
  });

  it('1MB 를 넘는 것은 1MB 안의 조각으로 나눠 보낸다', () => {
    const json = JSON.stringify({ text: '"\\'.repeat(PART_CHARS) + '가'.repeat(PART_CHARS) });
    const parts = split(json);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(Buffer.byteLength(p)).toBeLessThan(1024 * 1024);
    expect(parts.map((p) => (JSON.parse(p) as { part: string }).part).join('')).toBe(json);
    expect(split('{}')).toEqual(['{}']);
  });
});

it('확장 ID 는 공개 열쇠의 해시다', () => {
  // 가짜 열쇠 「test」의 sha256 앞 32자리를 a–p 로 옮긴 값.
  expect(extensionId(Buffer.from('test').toString('base64'))).toBe('jpignaibiiemhngfjkcpokkamffknabf');
});
