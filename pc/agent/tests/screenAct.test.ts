import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { actReasons, FakeScreen, holdAct, performAct, TypedMemory, type FakeWindow, type ScreenAct, type ScreenElement } from '../src/index.js';

const element = (ref: string, over: Partial<ScreenElement> = {}): ScreenElement => ({ ref, type: 'Button', name: '', depth: 1, rect: [0, 0, 10, 10], enabled: true, pressable: true, ...over });
const chat = (elements: ScreenElement[] = []): FakeWindow => ({
  id: 1, processId: 1, processStartedAt: 1, title: '민지', className: 'Chat', integrity: 'medium', minimized: false, elsewhere: false,
  program: { path: 'C:\\Apps\\chat.exe', processName: 'chat', name: '채팅', signature: 'valid', signer: 'CN=Example' },
  elements,
});
const box = (over: Partial<ScreenElement> = {}) => element('box', { type: 'Edit', name: '메시지 입력', pressable: false, value: '', ...over });
const press = (ref: string): ScreenAct => ({ do: 'press', ref, effect: 'none' });
const key = (k: Extract<ScreenAct, { do: 'key' }>['key']): ScreenAct => ({ do: 'key', key: k, effect: 'none' });
const reasons = (act: ScreenAct, elements: ScreenElement[], typed = false, over: Partial<FakeWindow> = {}) => actReasons(act, { ...chat(elements), ...over }, elements, typed);

describe('보내기·결제·지우기 직전의 신호', () => {
  it.each<[string, ScreenElement, string]>([
    ['이름', element('b', { name: '보내기' }), 'send'],
    ['설명', element('b', { help: '메시지 전송' }), 'send'],
    ['AutomationId', element('b', { automationId: 'btnSend' }), 'send'],
    ['영어', element('b', { name: 'Buy now' }), 'pay'],
    ['삭제', element('b', { name: '대화 삭제' }), 'delete'],
    ['링크', element('b', { type: 'Hyperlink', name: '여기' }), 'link'],
    ['실행 파일 이름', element('b', { type: 'ListItem', name: '설치.exe' }), 'executable'],
  ])('%s', (_name, target, reason) => {
    expect(reasons(press('b'), [target])).toEqual([reason]);
  });

  it('모델 표시는 묻는 쪽으로만 쓴다', () => {
    expect(reasons({ do: 'press', ref: 'b', effect: 'pay' }, [element('b', { name: '다음' })])).toEqual(['pay']);
    expect(reasons({ do: 'press', ref: 'b', effect: 'none' }, [element('b', { name: '보내기' })])).toEqual(['send']);
    expect(reasons(press('b'), [element('b', { name: '다음' })])).toEqual([]);
  });

  it('이름은 누를 수 있는 가장 가까운 요소의 것만 본다', () => {
    const tree = [element('pane', { name: '삭제', depth: 0, pressable: false }), element('b', { name: '보내기', depth: 1 }), element('t', { type: 'Text', depth: 2, pressable: false })];
    expect(reasons(press('t'), tree)).toEqual(['send']);
    expect(reasons(press('b'), [tree[0]!, element('b', { name: '닫기' })])).toEqual([]);
  });

  it('「확인」은 그 창의 글에 낱말이 있으면 묻는다', () => {
    const ok = element('ok', { name: '확인' });
    expect(reasons(press('ok'), [element('q', { type: 'Text', name: '파일을 삭제할까요?', pressable: false }), ok])).toEqual(['delete']);
    expect(reasons(press('ok'), [element('q', { type: 'Text', name: '저장했어요', pressable: false }), ok])).toEqual([]);
  });

  it.each(['Enter', 'Ctrl+Enter', 'Alt+S'] as const)('글 칸의 %s 는 묻는다', (k) => {
    expect(reasons(key(k), [box({ focused: true })])).toEqual(['send']);
  });

  it('여러 줄 편집기의 Enter 는 줄바꿈이다', () => {
    const editor = { program: { ...chat().program, processName: 'notepad' } };
    expect(reasons(key('Enter'), [box({ focused: true })], false, editor)).toEqual([]);
    expect(reasons(key('Ctrl+Enter'), [box({ focused: true })], false, editor)).toEqual(['send']);
  });

  it('글 칸 밖의 Enter 는 초점과 기본 단추의 이름으로 보고, 기본 단추를 모르면 묻는다', () => {
    const list = element('item', { type: 'ListItem', name: '민지', focused: true });
    expect(reasons(key('Enter'), [list])).toEqual(['send']);
    expect(reasons(key('Enter'), [list, element('d', { name: '닫기', defaultButton: true })])).toEqual([]);
    expect(reasons(key('Enter'), [list, element('d', { name: '결제', defaultButton: true })])).toEqual(['pay']);
    expect(reasons(key('Enter'), [element('d', { name: '삭제', focused: true }), element('c', { name: '취소', defaultButton: true })])).toEqual(['delete']);
  });

  it('글 칸 밖의 Delete·Backspace 는 지우기다', () => {
    const item = element('item', { type: 'ListItem', name: '사진', focused: true });
    expect(reasons(key('Delete'), [item])).toEqual(['delete']);
    expect(reasons(key('Backspace'), [item])).toEqual(['delete']);
    expect(reasons(key('Delete'), [box({ focused: true })])).toEqual([]);
    expect(reasons(key('Tab'), [item])).toEqual([]);
  });

  it('내용이 있는 칸의 replace 와 고른 글이 있는 칸의 insert 는 덮어쓰기다', () => {
    const type = (mode: 'insert' | 'replace'): ScreenAct => ({ do: 'type', ref: 'box', text: '네', mode, effect: 'none' });
    expect(reasons(type('replace'), [box({ value: '쓰던 글' })])).toEqual(['overwrite']);
    expect(reasons(type('replace'), [box()])).toEqual([]);
    expect(reasons(type('insert'), [box({ value: '쓰던 글' })])).toEqual([]);
    expect(reasons(type('insert'), [box({ value: '쓰던 글', selectedText: true })])).toEqual(['overwrite']);
  });

  it('이름 없는 자리는 그 프로그램에 글을 적은 뒤에만 묻는다', () => {
    const blank = [element('b')];
    expect(reasons(press('b'), blank)).toEqual([]);
    expect(reasons(press('b'), blank, true)).toEqual(['unnamed']);
  });

  it('요소 이름이 거의 없는 창(글 칸 하나와 이름 없는 칸)도 글을 적은 뒤의 누르기와 Enter 는 묻는다', () => {
    const doc = (focused: boolean) => element('doc', { type: 'Document', name: '', pressable: false, value: '곧 가', focused });
    const bare = (focused: boolean) => [element('pane', { type: 'Pane', pressable: false }), element('other', { type: 'Pane', pressable: false }), doc(focused)];
    expect(reasons(press('pane'), bare(false), true)).toEqual(['unnamed']);
    expect(reasons(key('Enter'), bare(true))).toEqual(['send']);
    expect(reasons(key('Enter'), bare(false))).toEqual(['send']);
  });
});

describe('글을 적은 기억', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pickle-typed-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('신원별로 1시간 기억하고 다시 켜도 남는다', () => {
    let now = 1_000_000;
    new TypedMemory(dir, () => now).note('a');
    const memory = new TypedMemory(dir, () => now);
    expect([memory.recent('a'), memory.recent('b')]).toEqual([true, false]);
    now += 60 * 60 * 1000;
    expect(memory.recent('a')).toBe(false);
  });
});

describe('실행 직전', () => {
  const scene = () => {
    const screen = new FakeScreen([chat([box({ value: '안녕' }), element('who', { type: 'ListItem', name: '민지', selected: true }), element('send', { name: '보내기', rect: [5, 5, 20, 10] }), element('pw', { type: 'Edit', password: true, value: 'hunter2', pressable: false })])]);
    return { screen, open: screen.open[0]! };
  };

  it('「보내기」에서 멈추고, 카드에는 가린 값과 고른 항목·누를 자리가 담긴다', async () => {
    const { screen } = scene();
    const held = await holdAct(screen, 1, press('send'), 'app');
    expect(screen.done).toEqual([]);
    expect(held.card).toEqual({ kind: 'screen-act', appId: 'app', program: '채팅', windowTitle: '민지', target: '보내기', fields: [{ name: '메시지 입력', value: '안녕' }, { name: '', value: '••••' }], selected: ['민지'], typed: '' });
    expect(held.mark).toEqual([5, 5, 20, 10]);
  });

  it('승인 한 번은 누르기 한 번이다', async () => {
    const { screen } = scene();
    const held = await holdAct(screen, 1, press('send'), 'app');
    await expect(performAct(screen, held)).resolves.toMatchObject({ kind: 'done' });
    await expect(performAct(screen, held)).resolves.toEqual({ kind: 'changed' });
    expect(screen.done).toEqual([['press', 1, 'send']]);
  });

  it.each<[string, (w: FakeWindow) => void]>([
    ['창 제목', (w) => (w.title = '회사 전체')],
    ['자리의 이름', (w) => (w.elements[2]!.name = '모두에게')],
    ['자리의 위치', (w) => (w.elements[2]!.rect = [50, 5, 20, 10])],
    ['위 요소의 이름', (w) => w.elements.splice(2, 0, element('p', { name: '다른 방', depth: 0, pressable: false }))],
    ['글 칸의 값', (w) => (w.elements[0]!.value = '안녕!')],
    ['가려진 글 칸의 값', (w) => (w.elements[3]!.value = 'other')],
    ['고른 항목', (w) => (w.elements[1]!.selected = false)],
    ['프로그램', (w) => (w.program.signer = 'CN=Other')],
    ['창', (w) => (w.processStartedAt = 2)],
    ['자리가 없음', (w) => w.elements.splice(2, 1)],
  ])('%s 이(가) 바뀌면 누르지 않는다', async (_name, change) => {
    const { screen, open } = scene();
    const held = await holdAct(screen, 1, press('send'), 'app');
    change(open);
    await expect(performAct(screen, held)).resolves.toEqual({ kind: 'changed' });
    expect(screen.done).toEqual([]);
  });

  it('기다리는 사이 사용자가 입력했으면 승인을 버린다', async () => {
    const { screen } = scene();
    const held = await holdAct(screen, 1, press('send'), 'app');
    held.touched();
    await expect(performAct(screen, held)).resolves.toEqual({ kind: 'changed' });
    expect(screen.done).toEqual([]);
  });

  it('적기는 적을 글을 카드에 담고, 승인하면 적는다', async () => {
    const { screen } = scene();
    const held = await holdAct(screen, 1, { do: 'type', ref: 'box', text: '갈게', mode: 'replace', effect: 'none' }, 'app');
    expect(held.card.typed).toBe('갈게');
    await expect(performAct(screen, held)).resolves.toEqual({ kind: 'done', result: { typed: 2 } });
    expect(screen.done).toEqual([['type', 1, 'box', '갈게', 'replace']]);
  });
});

describe('화면 조작: 허락 범위', () => {
  it('어느 자리에도 초점이 없는 Enter 는 기본 단추가 무해해도 묻는다', () => {
    expect(reasons(key('Enter'), [element('d', { name: '닫기', defaultButton: true }), box()])).toEqual(['send']);
  });

  it.each(['run.bat - 메모장', '*deploy.ps1 - 편집기', '.gitconfig - 메모장'])('제목이 %s 인 창의 저장은 묻는다', (title) => {
    expect(reasons(key('Ctrl+S'), [box()], false, { title })).toEqual(['executable']);
    expect(reasons(press('s'), [element('s', { name: '저장(S)' })], false, { title })).toEqual(['executable']);
  });

  it('글 파일의 저장은 묻지 않는다', () => {
    expect(reasons(key('Ctrl+S'), [box()], false, { title: '회의록.txt - 메모장' })).toEqual([]);
  });

  it('덮어쓰기 확인의 「예」는 묻는다', () => {
    const tree = [element('q', { type: 'Text', name: 'memo.txt 파일이 이미 있습니다. 바꾸시겠습니까?', pressable: false }), element('y', { name: '예(Y)' })];
    expect(reasons(press('y'), tree)).toEqual(['overwrite']);
  });
});
