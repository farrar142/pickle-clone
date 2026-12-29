import { describe, expect, it } from 'vitest';
import { buildPeerContext, buildSystemPrompt } from '../src/index.js';

const peer = { ownerName: '지은', pickleName: '콩이', alias: '민수', level: 'stranger' as const, note: '', never: ['연봉'], facts: [], quote: '약속 잡아 줘', messages: [], answers: [], rejections: [], allowed: ['reply' as const] };

describe('이번 일에만(명세 16 §3)', () => {
  it('말하는 쪽 프롬프트에 싣고 말하지 않는 것에 걸린 줄은 뺀다', () => {
    const system = buildPeerContext({ ...peer, allow: '이사한다고 말해도 돼\n연봉을 말해도 돼' }).system;
    expect(system).toContain('이사한다고 말해도 돼');
    expect(system).not.toContain('연봉');
    expect(buildPeerContext(peer).system).not.toContain('이번 일에만');
  });

  it('작업의 프롬프트에도 싣는다', () => {
    const base = { userName: '지은', pickleName: '콩이' };
    expect(buildSystemPrompt({ ...base, allowQuote: '이사한다고 말해도 돼' })).toContain('이사한다고 말해도 돼');
    expect(buildSystemPrompt(base)).not.toContain('이번 일에만');
  });
});
