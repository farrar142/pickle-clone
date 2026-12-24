import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { PcAsk, PcCall, PcInput, PcResult, PcToolName } from '@pickle/pc-protocol';
import { PcRuntime, type Journal } from '@pickle/pc-protocol/agent';
import { FakePhone } from '@pickle/pc-protocol/testing';
import { AppGrants, createJudge, FakeScreen, ScreenService, TypedMemory, type FakeWindow, type ScreenElement } from '../src/index.js';

const root = mkdtempSync(join(tmpdir(), 'pickle-screen-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const element = (ref: string, over: Partial<ScreenElement> = {}): ScreenElement => ({ ref, type: 'Button', name: '', depth: 1, rect: [100, 200, 40, 20], enabled: true, pressable: true, ...over });
const chat = (): FakeWindow => ({
  id: 7, processId: 1, processStartedAt: 1, title: '민지', className: 'Chat', integrity: 'medium', minimized: false, elsewhere: false,
  program: { path: 'C:\\Apps\\chat.exe', processName: 'chat', name: '채팅', signature: 'valid', signer: 'CN=Example' },
  elements: [element('box', { type: 'Edit', name: '메시지', pressable: false, value: '' }), element('send', { name: '보내기' })],
});

function pc() {
  const dir = mkdtempSync(join(root, 'pc-'));
  const screen = new FakeScreen([chat()]);
  const places = { pickle: 'C:\\Users\\a\\피클' } as never;
  const service = new ScreenService({ screen, grants: new AppGrants(dir), typed: new TypedMemory(dir), places, lookup: {} as never });
  const phone = new FakePhone();
  const journal = new Map<string, unknown>();
  const runtime = new PcRuntime({
    pcId: 'pc', userId: 'u', phonePublicKey: phone.publicKey,
    judge: createJudge({ places, lookup: {} as never, screen: (query) => service.judge(query) }),
    execute: service.execute,
    onRelease: (taskId) => service.release(taskId),
    journal: { get: (k) => journal.get(k), put: (k, v) => void journal.set(k, v) } as Journal,
  });
  let seq = 0;
  const call = (tool: PcToolName, input: PcInput = {}, taskId = 't'): PcCall => ({ id: `c${++seq}`, taskId, seq, tool, input, level: 'ask_when_needed', tainted: false });
  const approve = async (request: PcCall, asked: PcResult): Promise<PcResult> => runtime.handle({ ...request, approval: phone.approve('pc', request, askOf(asked)) });
  const use = async () => {
    const request = call('screen_use', { window: 7 });
    return approve(request, await runtime.handle(request));
  };
  return { screen, runtime, call, approve, use, journal, service };
}

const askOf = (result: PcResult): PcAsk => {
  if (result.status !== 'ask') throw new Error(JSON.stringify(result));
  return result.ask;
};
const send = { ref: 'send', effect: 'none' };
const pressed = (screen: FakeScreen) => screen.done.filter(([what]) => what === 'press');

describe('PC 의 화면 도구', () => {
  it('처음 쓰는 프로그램은 물은 뒤에 대상이 되고, 목록의 제목은 허락한 것만 보인다', async () => {
    const { runtime, call, use } = pc();
    const before = await runtime.handle(call('screen_windows'));
    expect(before).toMatchObject({ status: 'done', tainted: true, read: false, output: { text: '[7] 채팅 · 허락 필요' } });
    expect(await runtime.handle(call('screen_read'))).toMatchObject({ status: 'blocked' });
    const request = call('screen_use', { window: 7 });
    const asked = await runtime.handle(request);
    expect(askOf(asked)).toMatchObject({ reasons: ['screen_app'], screen: { kind: 'app-grant', name: '채팅' } });
    expect(await use()).toMatchObject({ status: 'done', ok: true });
    expect(await runtime.handle(call('screen_windows'))).toMatchObject({ output: { text: '[7] 채팅 · 허락함 — "민지"' } });
    expect(await runtime.handle(call('screen_read'))).toMatchObject({ status: 'done', tainted: true, read: true, pcRead: true, output: { text: expect.stringContaining('보내기') } });
  });

  it('보내기는 그림이 붙은 카드로 묻고, 서명하면 한 번 누른다', async () => {
    const { screen, runtime, call, use, approve } = pc();
    await use();
    const request = call('screen_press', send);
    const asked = await runtime.handle(request);
    const { screen: card, previewData, reasons } = askOf(asked);
    expect(reasons).toEqual(['send']);
    expect(card).toMatchObject({ kind: 'screen-act', target: '보내기', windowTitle: '민지', preview: { rect: [100, 200, 40, 20] } });
    expect(previewData).toBe(Buffer.from('window-7').toString('base64'));
    expect(pressed(screen)).toEqual([]);
    expect(await approve(request, asked)).toMatchObject({ status: 'done', ok: true });
    await approve(request, asked);
    expect(pressed(screen)).toEqual([['press', 7, 'send']]);
  });

  it('틀린 서명과 옛 앱의 서명은 받지 않는다', async () => {
    const { screen, runtime, call, use } = pc();
    await use();
    const request = call('screen_press', send);
    const { nonce } = askOf(await runtime.handle(request));
    const signature = new FakePhone().approve('pc', request, { nonce, expiresAt: 1, folder: '', reasons: [] }).signature;
    expect(await runtime.handle({ ...request, approval: { nonce, signature } })).toMatchObject({ status: 'rejected', code: 'bad_signature' });
    expect(pressed(screen)).toEqual([]);
  });

  it('승인한 사이에 화면이 바뀌면 누르지 않고 새 카드로 묻는다', async () => {
    const { screen, runtime, call, use, approve } = pc();
    await use();
    const request = call('screen_press', send);
    const asked = await runtime.handle(request);
    screen.open[0]!.title = '회사 전체';
    const again = await approve(request, asked);
    expect(askOf(again)).toMatchObject({ screen: { windowTitle: '회사 전체' } });
    expect(pressed(screen)).toEqual([]);
    expect(await approve(request, again)).toMatchObject({ status: 'done', ok: true });
    expect(pressed(screen)).toHaveLength(1);
  });

  it('창의 글과 그림은 실행 기록에 남기지 않고, 같은 요청에는 메모리의 답을 준다', async () => {
    const { screen, runtime, call, use, journal } = pc();
    await use();
    const read = call('screen_read');
    const first = await runtime.handle(read);
    const capture = call('screen_capture');
    expect(await runtime.handle(capture)).toMatchObject({ output: { image: { mime: 'image/png' } } });
    expect(JSON.stringify([...journal.values()])).not.toMatch(/보내기|민지|image/);
    screen.open[0]!.elements = [];
    expect(await runtime.handle(read)).toEqual(first);
    runtime.endTask('t');
    expect(await runtime.handle(read)).toMatchObject({ status: 'unknown' });
  });

  it('글을 적고, 다른 작업은 화면을 쓰지 못하며, 일이 끝나면 놓는다', async () => {
    const { screen, runtime, call, use } = pc();
    await use();
    expect(await runtime.handle(call('screen_type', { ref: 'box', text: '갈게', mode: 'insert', effect: 'none' }))).toMatchObject({ status: 'done', ok: true });
    expect(screen.done).toContainEqual(['type', 7, 'box', '갈게', 'insert']);
    expect(await runtime.handle(call('screen_use', { window: 7 }, 'other'))).toMatchObject({ status: 'blocked', reason: '다른 작업이 화면을 쓰고 있어요.' });
    runtime.endTask('t');
    expect(await runtime.handle(call('screen_use', { window: 7 }, 'other'))).toMatchObject({ status: 'done' });
  });

  it('허락을 거두면 다시 읽지 못한다', async () => {
    const { runtime, call, use, service } = pc();
    await use();
    service.host.revoke(service.host.apps()[0]!.appId);
    expect(await runtime.handle(call('screen_read'))).toMatchObject({ status: 'blocked' });
  });
});

describe('만지면 멈추고, 잠기면 멈춘다', () => {
  afterEach(() => void vi.useRealTimers());

  async function ready() {
    const made = pc();
    await made.use();
    const signals: unknown[][] = [];
    made.service.host.subscribe!((type, taskId) => signals.push([type, taskId]));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    return { ...made, signals };
  }

  it('만지는 동안의 누르기는 하지 않고, 3초 손을 떼면 알린다', async () => {
    const { screen, runtime, call, signals } = await ready();
    screen.emit({ type: 'userInput' });
    expect(await runtime.handle(call('screen_press', send))).toMatchObject({ status: 'paused', why: 'user' });
    // 읽기는 만지는 중에도 한다.
    expect(await runtime.handle(call('screen_read'))).toMatchObject({ status: 'done' });
    expect(pressed(screen)).toEqual([]);
    expect(signals).toEqual([]);
    vi.advanceTimersByTime(3000);
    expect(signals).toEqual([]);
  });

  it('멈춘 작업에만 손을 뗐다고 알리고, 다시 접속하면 다시 알린다', async () => {
    const { screen, runtime, call, service, signals } = await ready();
    screen.emit({ type: 'userInput' });
    await runtime.handle(call('screen_press', send));
    vi.advanceTimersByTime(2000);
    screen.emit({ type: 'userInput' });
    vi.advanceTimersByTime(2999);
    expect(signals).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(signals).toEqual([['screen_idle', 't']]);
    const again: unknown[] = [];
    service.host.subscribe!((type) => again.push(type));
    expect(again).toEqual(['screen_idle']);
  });

  it('잠기면 읽지도 않고, 잠겨 있는 동안은 손을 뗐다고 알리지 않는다', async () => {
    const { screen, runtime, call, signals } = await ready();
    screen.emit({ type: 'userInput' });
    await runtime.handle(call('screen_press', send));
    screen.emit({ type: 'desktop', available: false });
    expect(await runtime.handle(call('screen_read'))).toMatchObject({ status: 'paused', why: 'locked' });
    vi.advanceTimersByTime(3000);
    expect(signals).toEqual([['screen_locked', 't']]);
    screen.emit({ type: 'desktop', available: true });
    vi.advanceTimersByTime(3000);
    expect(signals.at(-1)).toEqual(['screen_idle', 't']);
  });

  it('PC 에서 멈추면 알리고, 그 작업의 화면 요청을 받지 않는다', async () => {
    const { runtime, call, service, signals } = await ready();
    service.stop();
    expect(signals).toEqual([['screen_stopped', 't']]);
    expect(await runtime.handle(call('screen_read'))).toMatchObject({ status: 'blocked' });
  });
});
