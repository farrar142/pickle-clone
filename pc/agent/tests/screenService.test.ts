import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { PcAsk, PcCall, PcInput, PcResult, PcToolName } from '@pickle/pc-protocol';
import { PcRuntime, type Journal } from '@pickle/pc-protocol/agent';
import { FakePhone } from '@pickle/pc-protocol/testing';
import { AgentState, AppGrants, createJudge, FakeScreen, ScreenService, ScreenSettings, TypedMemory, type FakeWindow, type ScreenElement } from '../src/index.js';

const root = mkdtempSync(join(tmpdir(), 'pickle-screen-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const element = (ref: string, over: Partial<ScreenElement> = {}): ScreenElement => ({ ref, type: 'Button', name: '', depth: 1, rect: [100, 200, 40, 20], enabled: true, pressable: true, ...over });
const chat = (): FakeWindow => ({
  id: 7, processId: 1, processStartedAt: 1, title: '민지', className: 'Chat', integrity: 'medium', minimized: false, elsewhere: false,
  program: { path: 'C:\\Apps\\chat.exe', processName: 'chat', name: '채팅', signature: 'valid', signer: 'CN=Example' },
  elements: [element('box', { type: 'Edit', name: '메시지', pressable: false, value: '' }), element('send', { name: '보내기' })],
});

function pc(now?: () => number) {
  const dir = mkdtempSync(join(root, 'pc-'));
  const screen = new FakeScreen([chat()]);
  const places = { home: 'C:\\Users\\a', pickle: 'C:\\Users\\a\\피클', program: 'C:\\Users\\a\\AppData\\Local\\Pickle' };
  const lookup = async (path: string) => ({ kind: 'facts' as const, facts: { real: path, kind: 'missing' as const, links: 1 } });
  const state = new AgentState(dir);
  const service = new ScreenService({ screen, grants: new AppGrants(dir), typed: new TypedMemory(dir), settings: new ScreenSettings(dir), state, places, lookup, ...(now ? { now } : {}) });
  const phone = new FakePhone();
  const journal = new Map<string, unknown>();
  const runtime = new PcRuntime({
    pcId: 'pc', userId: 'u', phonePublicKey: phone.publicKey,
    judge: createJudge({ places, lookup, screen: (query) => service.judge(query) }),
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
  return { screen, runtime, call, approve, use, journal, service, state, dir };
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

describe('좌표 누르기와 굴리기', () => {
  /** 요소가 거의 없는 창: 글 칸 하나와 이름 없는 판. 나머지는 그림으로만 보인다. */
  const bare = () => {
    const made = pc();
    made.screen.open[0]!.elements = [
      element('pane', { type: 'Pane', pressable: false, rect: [0, 0, 800, 600] }),
      element('box', { type: 'Document', pressable: false, value: '', depth: 2, rect: [0, 500, 700, 100] }),
    ];
    return made;
  };
  const shoot = async ({ runtime, call }: ReturnType<typeof pc>): Promise<string> => {
    const result = await runtime.handle(call('screen_capture'));
    if (result.status !== 'done') throw new Error(JSON.stringify(result));
    return /번호 (c\d+)/.exec(result.output.text)![1]!;
  };
  const clicks = (screen: FakeScreen) => screen.done.filter(([what]) => what === 'click');
  const at = (capture: string, x: number, y: number) => ({ capture, x, y, effect: 'none' });

  it('그림 좌표를 화면 좌표로 되돌려 누른다', async () => {
    const made = bare();
    made.screen.shot = { left: 100, top: 50, scale: 0.5 };
    await made.use();
    const capture = await shoot(made);
    expect(await made.runtime.handle(made.call('screen_click', { ...at(capture, 10, 20), count: 2 }))).toMatchObject({ status: 'done', ok: true });
    expect(clicks(made.screen)).toEqual([['click', 7, 120, 90, 2]]);
  });

  it('없는 그림 번호와 그림 밖의 점은 누르지 않는다', async () => {
    const made = bare();
    await made.use();
    const first = await shoot(made);
    const second = await shoot(made);
    for (const input of [at(first, 1, 1), at('c99', 1, 1), at(second, 800, 1), at(second, 1, 600)]) {
      expect(await made.runtime.handle(made.call('screen_click', input))).toMatchObject({ status: 'blocked' });
    }
    expect(clicks(made.screen)).toEqual([]);
  });

  it('좌표 아래의 이름 있는 자리는 그 이름으로 묻고, 서명하면 한 번 누른다', async () => {
    const made = pc();
    made.screen.open[0]!.elements[0]!.rect = [100, 100, 40, 20];
    await made.use();
    const request = made.call('screen_click', at(await shoot(made), 110, 210));
    const asked = await made.runtime.handle(request);
    expect(askOf(asked)).toMatchObject({ reasons: ['send'], screen: { target: '보내기', preview: { rect: [100, 200, 40, 20] } } });
    expect(await made.approve(request, asked)).toMatchObject({ status: 'done', ok: true });
    expect(clicks(made.screen)).toEqual([['click', 7, 110, 210, 1]]);
  });

  it('글을 적은 뒤의 이름 없는 자리 누르기는 묻고, 그 점을 그림에 표시한다', async () => {
    const made = bare();
    await made.use();
    const capture = await shoot(made);
    expect(await made.runtime.handle(made.call('screen_click', at(capture, 750, 550)))).toMatchObject({ status: 'done' });
    await made.runtime.handle(made.call('screen_type', { ref: 'box', text: '곧 가', mode: 'insert', effect: 'none' }));
    const asked = await made.runtime.handle(made.call('screen_click', at(await shoot(made), 750, 550)));
    expect(askOf(asked)).toMatchObject({ reasons: ['unnamed'], screen: { target: '', preview: { rect: [738, 538, 24, 24] } } });
    expect(clicks(made.screen)).toHaveLength(1);
  });

  it('누를 자리 둘레가 달라졌으면 누르지 않고 다시 찍으라고 한다', async () => {
    const made = bare();
    await made.use();
    const capture = await shoot(made);
    made.screen.stale = true;
    expect(await made.runtime.handle(made.call('screen_click', at(capture, 5, 5)))).toMatchObject({ status: 'done', ok: false, output: { text: expect.stringContaining('다시') } });
  });

  it('굴리기는 ref 나 좌표로 묻지 않고, 사용자가 만지면 멈춘다', async () => {
    const made = pc();
    await made.use();
    const capture = await shoot(made);
    expect(await made.runtime.handle(made.call('screen_scroll', { ref: 'send', amount: 3 }))).toMatchObject({ status: 'done', ok: true });
    expect(await made.runtime.handle(made.call('screen_scroll', { capture, x: 5, y: 6, amount: -2 }))).toMatchObject({ status: 'done', ok: true });
    expect(made.screen.done.filter(([what]) => what === 'scroll')).toEqual([['scroll', 7, { ref: 'send' }, 3], ['scroll', 7, { x: 5, y: 6, capture: 1 }, -2]]);
    made.screen.emit({ type: 'userInput' });
    expect(await made.runtime.handle(made.call('screen_scroll', { ref: 'send', amount: 1 }))).toMatchObject({ status: 'paused', why: 'user' });
  });
});

describe('PC 쪽 장치', () => {
  it('다루는 동안 띠를 띄우고 작업이 끝나면 내린다. 띠의 「멈추기」는 그 작업을 멈춘다', async () => {
    const { screen, runtime, call, use, service } = pc();
    await use();
    expect(screen.bannerText).toBe('채팅');
    screen.emit({ type: 'stopPressed' });
    expect(await runtime.handle(call('screen_read'))).toMatchObject({ status: 'blocked' });
    service.release('t');
    expect(screen.bannerText).toBeNull();
  });

  it('창 그림은 1시간에 120장까지만 만든다', async () => {
    let now = 1_000_000;
    const { runtime, call, use } = pc(() => now);
    await use();
    for (let i = 0; i < 120; i++) await runtime.handle(call('screen_capture'));
    expect(await runtime.handle(call('screen_capture'))).toMatchObject({ ok: false, output: { text: expect.stringContaining('120') } });
    now += 60 * 60 * 1000;
    expect(await runtime.handle(call('screen_capture'))).toMatchObject({ ok: true });
  });
});

describe('화면 조작: 허락 범위', () => {
  it('판정 때 멈춰 있던 누르기는 실행 때 조용해졌어도 하지 않는다', async () => {
    let now = 1_000_000;
    const { screen, service, use, call } = pc(() => now);
    await use();
    screen.emit({ type: 'userInput' });
    const request = call('screen_press', send);
    expect(await service.judge(request)).toEqual({ kind: 'run' });
    now += 10_000;
    expect(await service.execute(request, {} as never)).toMatchObject({ paused: { why: 'user' } });
    expect(pressed(screen)).toEqual([]);
  });

  it('PC 에서 멈춘 작업은 서버가 놓으라고 해도 다시 다루지 못한다', async () => {
    const { runtime, call, use, service } = pc();
    await use();
    service.stop();
    service.release('t');
    expect(await runtime.handle(call('screen_use', { window: 7 }))).toMatchObject({ status: 'blocked' });
  });

  it('적다가 도우미가 죽어도 그 프로그램에 적은 것으로 기억한다', async () => {
    const { screen, runtime, call, use } = pc();
    screen.open[0]!.elements.push(element('icon'));
    await use();
    screen.type = async () => {
      throw new Error('exited');
    };
    await runtime.handle(call('screen_type', { ref: 'box', text: '갈게', mode: 'insert', effect: 'none' })).catch(() => {});
    expect(askOf(await runtime.handle(call('screen_press', { ref: 'icon', effect: 'none' })))).toMatchObject({ reasons: ['unnamed'] });
  });
});

describe('화면 다루기 스위치와 거두기', () => {
  it('받은 적 없는 PC 의 팝업에는 없고, 서버가 주면 보인다', async () => {
    const { service } = pc();
    expect(service.popup()).toBeUndefined();
    await service.host.available();
    expect(service.popup()).toEqual({ on: true, grants: 0, recent: [] });
  });

  it('끄면 화면 요청이 모두 막히고 다루는 프로그램이 비며, 켜면 허락이 돌아온다', async () => {
    const { screen, runtime, call, use, service } = pc(() => 1000);
    await use();
    await runtime.handle(call('screen_read'));
    expect(service.popup()).toEqual({ on: true, grants: 1, recent: [{ name: '채팅', at: 1000 }] });
    service.setOn(false);
    expect(screen.bannerText).toBeNull();
    expect(service.host.apps()).toEqual([]);
    for (const [tool, input] of [['screen_windows', {}], ['screen_use', { window: 7 }], ['screen_read', {}], ['screen_press', send]] as const) {
      expect(await runtime.handle(call(tool, input, 'u'))).toMatchObject({ status: 'blocked', code: 'screen_forbidden' });
    }
    service.setOn(true);
    expect(service.host.apps()).toHaveLength(1);
  });

  it('카드를 보인 뒤에 끄면 서명이 와도 누르지 않는다', async () => {
    const { screen, runtime, call, use, approve, service } = pc();
    await use();
    const request = call('screen_press', send);
    const asked = await runtime.handle(request);
    service.setOn(false);
    expect(await approve(request, asked)).not.toMatchObject({ ok: true });
    expect(pressed(screen)).toEqual([]);
  });

  it('허락을 모두 지우면 프로그램을 다시 묻는다', async () => {
    const { screen, runtime, call, use, service } = pc();
    await use();
    service.clearGrants();
    expect(service.host.apps()).toEqual([]);
    expect(screen.bannerText).toBeNull();
    expect(await runtime.handle(call('screen_read'))).toMatchObject({ status: 'blocked' });
    expect(await runtime.handle(call('screen_use', { window: 7 }))).toMatchObject({ status: 'ask' });
  });

  it('상태 파일이 깨졌으면 꺼진 것으로 본다', async () => {
    const { runtime, call, service, dir } = pc();
    writeFileSync(join(dir, 'screen.json'), '{');
    expect(service.popup()).toMatchObject({ on: false });
    expect(await runtime.handle(call('screen_windows'))).toMatchObject({ status: 'blocked' });
  });
});

describe('저장 대화상자', () => {
  const save = (name: string): FakeWindow => ({
    ...chat(), className: '#32770', title: '다른 이름으로 저장',
    elements: [element('name', { type: 'Edit', automationId: '1001', pressable: false, value: name }), element('host', { type: 'ComboBox', automationId: 'FileNameControlHost' }), element('ok', { name: '저장', automationId: '1' }), element('no', { name: '취소', automationId: '2' })],
  });
  const folder = 'C:\\Users\\a\\피클';

  async function press(name: string, ref: string) {
    const t = pc();
    t.screen.open.splice(0, 1, save(name));
    await t.use();
    const request = t.call('screen_press', { ref, effect: 'none' });
    let result = await t.runtime.handle(request);
    if (result.status === 'ask') result = await t.approve(request, result);
    expect(result).toMatchObject({ status: 'done', ok: true });
    return (path: string) => t.state.isTainted(path, Buffer.alloc(0));
  }

  it('저장한 파일의 출처를 기록한다', async () => {
    const tainted = await press(`${folder}\\memo.txt`, 'ok');
    expect(tainted(`${folder}\\memo.txt`)).toBe(true);
    expect(tainted(`${folder}\\memo.md`)).toBe(false);
  });

  it('확장자 없이 적은 이름은 프로그램이 붙인 확장자까지 기록한다', async () => {
    const tainted = await press(`${folder}\\memo`, 'ok');
    expect(tainted(`${folder}\\memo.txt`)).toBe(true);
    expect(tainted(`${folder}\\memo2.txt`)).toBe(false);
  });

  it('취소는 기록하지 않는다', async () => {
    expect((await press(`${folder}\\memo.txt`, 'no'))(`${folder}\\memo.txt`)).toBe(false);
  });
});

