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

describe('손짓', () => {
  it('두 손가락 누르기는 그 자리의 오른쪽 누르기다', () => {
    const { input, sent } = make();
    input.rightTap(320, 200);
    expect(sent).toEqual([{ t: 'move', x: 640, y: 360 }, { t: 'menu' }]);
  });

  it('확대한 화면에서 쓸면 먼저 보이는 곳이 옮겨지고, 가장자리를 넘은 만큼만 원격 화면을 스크롤한다', () => {
    const { view, input, sent } = make();
    input.zoom(2, 320, 200);
    input.swipe(320, 200, 0, -40);
    expect(sent).toEqual([]);
    expect(view.toVideo(320, 200)).toEqual({ x: 640, y: 400 });
    input.swipe(320, 200, 0, -1000);
    expect(view.offset.y).toBe(-360);
    expect(sent.filter((m) => m.t === 'scroll')).toHaveLength(1);
  });

  it('한 손가락 끌기는 확대한 화면에서도 옮기지 않고 스크롤한다', () => {
    const { view, input, sent } = make();
    input.zoom(2, 320, 200);
    const before = view.offset;
    input.scroll(320, 200, 0, -1000);
    expect(view.offset).toEqual(before);
    expect(sent.filter((m) => m.t === 'scroll')).toHaveLength(1);
  });

  it('자판이 올라와 화면이 낮아지면 누른 곳이 보인다', () => {
    const { view, input } = make();
    const video = { width: 1280, height: 720 };
    input.resize({ width: 400, height: 800 }, video);
    input.zoom(3, 200, 400);
    input.tap(200, 590);
    const tapped = view.toVideo(200, 590)!;
    input.resize({ width: 400, height: 300 }, video, true);
    expect(view.isVisible(tapped)).toBe(true);
  });
});

describe('보이는 곳', () => {
  const video = { width: 1280, height: 720 };
  const portrait = { width: 400, height: 800 };
  const landscape = { width: 800, height: 360 };

  function at(screen: { width: number; height: number }) {
    const t = make();
    t.input.resize(screen, video);
    return t;
  }

  it('세로는 1.8배로 가운데, 가로는 전체가 보이게 열고 「가운데로」가 돌려놓는다', () => {
    const { view, input } = at(portrait);
    expect(view.zoom).toBe(1.8);
    expect(view.toVideo(200, 400)).toEqual({ x: 640, y: 360 });
    input.zoom(0.1, 200, 400);
    expect([view.zoom, view.toScreen({ x: 0, y: 0 }).x, view.toScreen({ x: 1280, y: 0 }).x]).toEqual([1, 0, 400]);
    input.center();
    expect(view.zoom).toBe(1.8);

  });

  it('가로로 돌리면 영상의 네 귀가 화면 안에 있고, 확대했다가 「가운데로」 해도 같다', () => {
    const { view, input } = at(portrait);
    const corners = () => [[0, 0], [video.width, 0], [0, video.height], [video.width, video.height]].map(([x, y]) => view.isVisible({ x: x!, y: y! }));
    input.pan(-100, 0);
    input.resize(landscape, video);
    expect([view.zoom, ...corners()]).toEqual([1, true, true, true, true]);
    input.zoom(3, 400, 180);
    input.center();
    expect([view.zoom, ...corners()]).toEqual([1, true, true, true, true]);
  });

  it('세로 폰에서 자판이 뜬 채 새로 열면 낮은 화면이어도 가로로 보지 않고, 글 크기는 폭을 따른다', () => {
    const { view, input } = make();
    const full = (1.8 * portrait.width) / video.width;
    input.resize({ width: 400, height: 360 }, video, true);
    expect(view.scale).toBeCloseTo(full);
    input.resize(portrait, video, true);
    expect(view.scale).toBeCloseTo(full);
    input.center();
    expect(view.zoom).toBe(1.8);

    const low = make();
    low.input.resize({ width: 400, height: 200 }, video, true);
    expect(low.view.scale).toBeCloseTo(full);
  });

  it('화면 크기가 같아도 방향이 늦게 바뀌면 그 방향의 처음 상태로 연다', () => {
    const { view, input } = make();
    input.resize(portrait, video, false);
    input.resize(portrait, video, true);
    expect(view.zoom).toBe(1.8);
  });

  it('확대한 채 옮기면 영상의 네 모서리에 닿고 빈 곳은 생기지 않는다', () => {
    const { view, input } = at(portrait);
    input.pan(9999, 9999);
    expect(view.toVideo(0, view.toScreen({ x: 0, y: 0 }).y)!.x).toBeCloseTo(0);
    expect(view.toScreen({ x: 0, y: 0 }).x).toBeCloseTo(0);
    input.pan(-9999, -9999);
    expect(view.toScreen({ x: 1280, y: 720 }).x).toBeCloseTo(400);
  });

  it('누른 자리와 끈 자리는 확대를 거쳐 영상 좌표가 된다', () => {
    const { view, input, sent } = at(portrait);
    input.pan(-9999, 0);
    const from = view.toScreen({ x: 1200, y: 100 });
    const to = view.toScreen({ x: 1100, y: 100 });
    input.dragStart(from.x, from.y);
    input.dragMove(to.x, to.y);
    input.dragEnd();
    expect(sent.filter((m) => m.t === 'move')).toEqual([{ t: 'move', x: 1200, y: 100 }, { t: 'move', x: 1100, y: 100 }]);
  });

  it('키보드로 높이가 줄어도 배율과 보던 가운데가 남고 누른 자리가 맞는다', () => {
    const { view, input } = at(portrait);
    input.pan(-100, 0);
    const scale = view.scale;
    const middle = view.middle();
    input.resize({ width: 400, height: 200 }, video, true);
    expect(view.scale).toBeCloseTo(scale);
    expect(view.middle().x).toBeCloseTo(middle.x);
    expect(view.middle().y).toBeCloseTo(middle.y);
    const s = view.toScreen({ x: 700, y: 300 });
    expect(view.toVideo(s.x, s.y)!.x).toBeCloseTo(700);
  });

  it('트랙패드 커서는 트랙패드 모드에서만 있고, 화면 밖으로 가지 않게 보이는 곳이 따라간다', () => {
    const { view, input } = at(portrait);
    expect(input.cursorOnScreen()).toBeNull();
    input.setMode('trackpad');
    expect(input.cursorOnScreen()).toEqual({ x: 200, y: 400 });
    input.moveCursor(100, 0);
    expect(input.cursorOnScreen()!.x).toBeCloseTo(300);
    input.moveCursor(100, 0);
    expect(input.cursorOnScreen()!.x).toBeCloseTo(352);
    input.moveCursor(9999, 0);
    expect(input.cursorOnScreen()!.x).toBeGreaterThan(399);
    expect(view.toScreen({ x: 1280, y: 0 }).x).toBeCloseTo(400);
    input.center();
    expect(input.cursorOnScreen()).toEqual({ x: 200, y: 400 });
    input.setMode('direct');
    expect(input.cursorOnScreen()).toBeNull();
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
