import { describe, expect, it } from 'vitest';
import { heardPart, isEcho, SentenceBuffer } from '../../src/voice/text.js';
import { Segmenter, type SegmentEvent } from '../../src/voice/vad.js';
import { loudness, quiet, tone } from '../voiceHelpers.js';

describe('문장 자르기', () => {
  it('흘려받은 조각을 문장 단위로 낸다', () => {
    const b = new SentenceBuffer();
    expect(b.push('네, 좋')).toEqual([]);
    expect(b.push('아요. 금요일은 3.')).toEqual(['네, 좋아요.']);
    expect(b.push('5점이에요! 그럼')).toEqual(['금요일은 3.5점이에요!']);
    expect(b.flush()).toEqual(['그럼']);
  });
});

describe('메아리와 들려준 데까지', () => {
  it('말하는 문장과 거의 같은 글만 메아리다', () => {
    const saying = ['금요일 일곱 시에 두 명으로 잡을게요.'];
    expect(isEcho('금요일 일곱시에 두명으로 잡을게요', saying)).toBe(true);
    expect(isEcho('일곱 시에 두 명으로 잡을', saying)).toBe(true);
    expect(isEcho('아니 토요일로 해 줘', saying)).toBe(false);
    expect(isEcho('금요일', saying)).toBe(false);
  });

  it('끊긴 문장은 낱말 단위로 들려준 데까지다', () => {
    expect(heardPart('하나 둘 셋 넷', 3600 * 5)).toBe('하나 둘');
    expect(heardPart('하나 둘', 3600 * 100)).toBe('하나 둘');
    expect(heardPart('하나둘셋', 3600)).toBe('');
  });
});

describe('말 끝 알아채기', () => {
  it('0.6초 조용하면 한 말로 끝나고, 그보다 짧은 뜸은 잇는다', async () => {
    const events: SegmentEvent[] = [];
    const s = new Segmenter(loudness, (e) => events.push(e));
    for (const pcm of [quiet(500), tone(500), quiet(400), tone(500), quiet(500)]) await s.push(pcm);
    expect(events.filter((e) => e.type !== 'voice').map((e) => e.type)).toEqual(['start']);
    await s.push(quiet(300));
    const end = events.at(-1)!;
    expect(end.type).toBe('end');
    expect(end.type === 'end' && end.voicedMs).toBeGreaterThan(900);
    // 시작 앞의 소리도 들어 있다.
    expect(end.type === 'end' && end.audio.length).toBeGreaterThan(16 * 2000);
  });
});
