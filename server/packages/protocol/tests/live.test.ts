import { describe, expect, it } from 'vitest';
import { liveViewUrl, PICKLE_LIVE_FUNCTIONS, reportEveryMs } from '../src/index.js';
import { fixtureText } from './fixtures.js';

describe('직접 조작의 약속', () => {
  it('가짜 화면은 window.pickleLive 함수를 빠짐없이 갖는다', () => {
    const list = /\[('setMode'[^\]]*)\]/.exec(fixtureText('live/fake-page.html'))![1]!;
    expect([...list.matchAll(/'(\w+)'/g)].map((m) => m[1])).toEqual([...PICKLE_LIVE_FUNCTIONS]);
  });

  it('알리는 창은 30초와 조작 시간의 1/10 가운데 짧은 쪽', () => {
    expect([reportEveryMs(600), reportEveryMs(20)]).toEqual([30_000, 2_000]);
  });

  it('토큰은 주소의 조각에 둔다', () => {
    expect(liveViewUrl('https://live.example.test/', 'abc')).toBe('https://live.example.test/s/#abc');
  });
});
