import { describe, expect, it } from 'vitest';
import { buildSystemPrompt } from '../src/index.js';

const waiting = [{ task: '저녁 예약', title: '전화 확인', options: [{ id: 'a', label: '걸기' }] }];

describe('buildSystemPrompt 의 답 언어와 화면 언어', () => {
  it('방금 쓴 말이 영어·일본어면 그 언어로도 한 번 더 적어 둔다', () => {
    const prompt = (said: 'en' | 'ja') => buildSystemPrompt({ userName: 'a', pickleName: 'b', said }).split('\n').at(-1);
    expect(prompt('en')).toContain('Reply in English only');
    expect(prompt('ja')).toContain('日本語だけで返答してください');
  });

  it('화면이 영어·일본어면 단추를 화면의 이름으로 부르게 한다', () => {
    const p = buildSystemPrompt({ userName: 'a', pickleName: 'b', locale: 'en', waiting });
    expect(p).toContain('「걸기」는 「Call」');
    expect(p).toContain('선택지: 「Call」');
    expect(buildSystemPrompt({ userName: 'a', pickleName: 'b', locale: 'ja' })).toContain('「걸기」는 「発信」');
    expect(buildSystemPrompt({ userName: 'a', pickleName: 'b', locale: 'ko', waiting })).toContain('선택지: 「걸기」');
  });
});
