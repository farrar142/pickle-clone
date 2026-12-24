import { describe, expect, it, vi } from 'vitest';
import { createJudge, FakeScreen, type FakeWindow, type PolicyPlaces } from '../src/index.js';

const notepad: FakeWindow = {
  id: 7, processId: 1, processStartedAt: 1, title: '메모', className: 'Notepad', integrity: 'medium', minimized: false, elsewhere: false,
  program: { path: 'C:\\Windows\\notepad.exe', processName: 'notepad', name: '메모장', signature: 'valid', signer: 'CN=Example' },
  elements: [{ ref: 'e1', type: 'Edit', name: '글', depth: 0, rect: [0, 0, 100, 20], value: '', enabled: true, pressable: false }],
};

describe('가짜 화면', () => {
  it('창을 읽고 적고, 사건을 듣는다', async () => {
    const screen = new FakeScreen([structuredClone(notepad)]);
    expect((await screen.windows()).map((w) => w.program.processName)).toEqual(['notepad']);
    await screen.type(7, 'e1', '안녕', 'insert');
    expect((await screen.tree(7))[0]!.value).toBe('안녕');
    const heard = vi.fn();
    const stop = screen.watch(heard);
    screen.emit({ type: 'userInput' });
    stop();
    screen.emit({ type: 'userInput' });
    expect(heard).toHaveBeenCalledTimes(1);
    await expect(screen.press(7, 'gone')).rejects.toThrow();
  });

  it('화면 도구의 판정이 생기기 전에는 「바로」가 아니라 막음이다', async () => {
    const judge = createJudge({ places: {} as PolicyPlaces, lookup: async () => null as never, addresses: async () => ({ kind: 'run' }) });
    expect(await judge({ taskId: 't', tool: 'screen_press', input: { ref: 'e1', effect: 'none' }, level: 'ask_when_needed', tainted: false })).toMatchObject({ kind: 'block' });
  });
});
