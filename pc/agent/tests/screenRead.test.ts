import { describe, expect, it } from 'vitest';
import { captureWindow, FakeScreen, redactElements, renderTree, type ScreenElement } from '../src/index.js';

const element = (over: Partial<ScreenElement>): ScreenElement => ({ ref: 'e1', type: 'Edit', name: '', depth: 0, rect: [1, 2, 30, 10], enabled: true, pressable: false, ...over });

describe('PC 를 떠나기 전 가리기', () => {
  it('비밀번호 칸·비밀 이름의 칸·비밀 꼴의 글은 값을 싣지 않고 자리를 칠한다', () => {
    const token = `ghp_${'a'.repeat(36)}`;
    const { elements, masked, unmaskable } = redactElements([
      element({ password: true, name: '123456', help: '123456', rect: [0, 0, 5, 5] }),
      element({ name: '인증번호 123456', value: '123456', rect: [0, 10, 5, 5] }),
      element({ type: 'Text', name: `키 ${token}`, rect: [0, 20, 5, 5] }),
      element({ name: '제목', value: '회의', rect: [0, 30, 5, 5] }),
      element({ type: 'Button', name: '비밀번호 바꾸기', rect: [0, 40, 5, 5] }),
    ]);
    expect(JSON.stringify(elements)).not.toMatch(/123456|ghp_/);
    expect(elements[3]!.value).toBe('회의');
    expect(masked).toEqual([[0, 0, 5, 5], [0, 10, 5, 5], [0, 20, 5, 5]]);
    expect(unmaskable).toBe(false);
  });

  it('가릴 값의 자리를 모르면 찍지 않는다', async () => {
    const screen = new FakeScreen([{ id: 1, processId: 1, processStartedAt: 1, title: '', className: '', integrity: 'medium', minimized: false, elsewhere: false, program: { path: 'a.exe', processName: 'a', name: 'a', signature: 'none' }, elements: [element({ name: '비밀번호', value: 'x', rect: [0, 0, 0, 0] })] }]);
    await expect(captureWindow(screen, 1)).rejects.toMatchObject({ why: 'unmaskable' });
    expect(screen.done).toEqual([]);
  });

  it('요소 나무는 400개까지', () => {
    const text = renderTree(Array.from({ length: 401 }, (_, i) => element({ ref: `e${i + 1}`, type: 'Text' })));
    expect(text.split('\n')).toHaveLength(401);
    expect(text).toContain('나머지 1개');
  });
});
