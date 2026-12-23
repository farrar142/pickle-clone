import { describe, expect, it } from 'vitest';
import { InputController } from '../src/page/input.js';
import { KEY, keysymFor } from '../src/page/keys.js';
import { textDiff } from '../src/page/text.js';
import { View } from '../src/page/view.js';
import type { InputMessage } from '../src/page/wire.js';

/** 640x400 화면에 1280x720 영상: 배율 0.5, 위아래 여백 20. */
function make() {
  const view = new View();
  view.screen = { width: 640, height: 400 };
  view.video = { width: 1280, height: 720 };
  const sent: InputMessage[] = [];
  const input = new InputController(view, (m) => sent.push(m), { viewChanged: () => {}, keyboard: () => {} });
  const keys = () => sent.flatMap((m) => (m.t === 'keydown' ? [m.keysym] : []));
  return { view, input, sent, keys };
}

describe('좌표', () => {
  it('여백·확대·이동을 거쳐 영상 좌표가 되고, 영상 밖은 누르지 않는다', () => {
    const { view, input, sent } = make();
    input.tap(320, 200);
    input.tap(320, 5);
    expect(sent).toEqual([{ t: 'move', x: 640, y: 360 }, { t: 'down' }, { t: 'up' }]);
    input.zoom(2, 320, 200);
    expect(view.toVideo(320, 200)).toEqual({ x: 640, y: 360 });
    input.pan(1000, 0);
    expect(view.toVideo(0, 200)).toEqual({ x: 0, y: 360 });
    input.center();
    expect(view.zoom).toBe(1);
  });

  it('트랙패드 모드는 커서를 옮기고 그 자리를 누른다', () => {
    const { input, sent } = make();
    input.setMode('trackpad');
    input.moveCursor(10, -10);
    input.tap(0, 0);
    input.dragStart(100, 100);
    input.dragMove(105, 100);
    input.dragEnd();
    expect(sent.filter((m) => m.t === 'move')).toEqual([
      { t: 'move', x: 660, y: 340 },
      { t: 'move', x: 660, y: 340 },
      { t: 'move', x: 660, y: 340 },
      { t: 'move', x: 670, y: 340 },
    ]);
  });

  it('스크롤은 손가락의 반대쪽 휠 칸이다(위로 밀면 아래로)', () => {
    const { input, sent } = make();
    input.scroll(320, 200, 0, -20);
    input.scroll(320, 200, 0, -10);
    expect(sent.filter((m) => m.t === 'scroll')).toEqual([{ t: 'scroll', dx: 0, dy: 1 }]);
  });
});

describe('글', () => {
  it('직전 값과 달라진 부분만 지우고 넣는다(한글 조합)', () => {
    expect(textDiff('안녕ㅎ', '안녕하')).toEqual({ erase: 1, insert: ['하'] });
    const { input, keys } = make();
    for (const value of ['ㅎ', '하', '한', '한글']) input.text(value);
    const u = (c: string) => keysymFor(c)!;
    expect(keys()).toEqual([u('ㅎ'), KEY.backspace, u('하'), KEY.backspace, u('한'), u('글')]);
    expect(u('한')).toBe(0x0100d55c);
  });

  it('붙여넣기는 500자까지이고 줄바꿈은 Enter, 제어 문자는 버린다', () => {
    const { input, keys } = make();
    input.paste(`a\r\n\u0007é${'x'.repeat(600)}`);
    expect(keys().slice(0, 3)).toEqual([0x61, KEY.enter, 0xe9]);
    expect(keys()).toHaveLength(499);
  });
});
