import { describe, expect, it } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import { CONTACT_LEVELS, type ContactLevel } from '@pickle/protocol';
import { buildPeerContext, checkOutbound, hitsNever, peerToolSet, type PeerContextInput } from '../src/peer.js';
import type { ModelRouter } from '../src/router.js';

const facts: PeerContextInput['facts'] = [
  { text: '커피를 좋아해', minLevel: 'acquaintance' },
  { text: '화요일 저녁은 바빠', minLevel: 'close' },
  { text: '당뇨가 있어', minLevel: 'all' },
  { text: '홍대 병원에 다녀', minLevel: 'acquaintance' },
];

const input = (over: Partial<PeerContextInput> = {}): PeerContextInput => ({
  ownerName: '지은',
  pickleName: '피클이',
  alias: '민수',
  level: 'stranger',
  note: '',
  never: ['병원'],
  facts,
  quote: '민수한테 저녁 되는지 물어봐',
  messages: [],
  answers: [],
  rejections: [],
  allowed: ['reply', 'ask_owner'],
  ...over,
});

const all = (i: PeerContextInput) => JSON.stringify(buildPeerContext(i));

describe('buildPeerContext', () => {
  it.each<[ContactLevel, string[]]>([
    ['stranger', []],
    ['acquaintance', ['커피를 좋아해']],
    ['close', ['커피를 좋아해', '화요일 저녁은 바빠']],
    ['all', ['커피를 좋아해', '화요일 저녁은 바빠', '당뇨가 있어']],
  ])('%s 단계에 들어가는 사실', (level, expected) => {
    const text = all(input({ level }));
    expect(facts.map((f) => f.text).filter((f) => text.includes(f))).toEqual(expected);
  });

  it('단계 이름·목록 줄·걸린 사실과 답은 넣지 않는다', () => {
    for (const level of CONTACT_LEVELS) {
      const text = all(
        input({
          level,
          note: '반말 금지\n병원 얘기는 하지 마',
          answers: [{ question: '어디야?', answer: '지금 병원이야' }],
          rejections: [{ what: '2026년 12월 26일 (토) 19:00 약속', text: '병원 가야 해' }],
        }),
      );
      expect(text).not.toMatch(/stranger|acquaintance|\bminLevel\b|처음 보는|알고 지내는|친한|전부 공유/);
      expect(text).not.toContain('병원');
      expect(text).toContain('반말 금지');
      expect(text).toContain('답하지 않았습니다');
    }
    expect(all(input())).not.toContain('알려 줘도 되는');
  });

  it('인용은 내 주인의 것만, 상대의 말은 자료로 표시한다', () => {
    const { messages } = buildPeerContext(input({ quote: null, messages: [{ mine: false, text: '저녁 돼?' }, { mine: true, text: '확인할게요' }] }));
    expect(JSON.stringify(messages)).not.toContain('[주인의 부탁]');
    expect(messages.slice(0, 2)).toEqual([
      { role: 'user', content: '[상대 피클] 저녁 돼?' },
      { role: 'assistant', content: '확인할게요' },
    ]);
  });
});

it('도구는 이번 차례에 쓸 수 있는 것뿐이다', () => {
  expect(Object.keys(peerToolSet(['reply', 'ask_owner']))).toEqual(['reply', 'ask_owner']);
  expect(Object.keys(peerToolSet(['reply', 'propose', 'request_owner_action']))).toEqual(['reply', 'propose', 'request_owner_action']);
});

describe('checkOutbound', () => {
  const guard = (...verdicts: string[]) => {
    let n = 0;
    const light = new MockLanguageModelV4({
      doGenerate: async () =>
        ({
          content: [{ type: 'text', text: JSON.stringify({ blocked: verdicts[Math.min(n++, verdicts.length - 1)] }) }],
          finishReason: { unified: 'stop', raw: 'x' },
          usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
          warnings: [],
        }) as never,
    });
    const router: ModelRouter = { model: () => light };
    return { router, light };
  };
  const of = (text: string) => ({ text, never: ['우리 집 주소'], note: '', owner: [] });

  it('목록 줄이 그대로 든 글은 모델 없이 막는다', async () => {
    const g = guard('none');
    expect(await checkOutbound(g.router, of('우리집  주소는 비밀'))).toEqual({ ok: false, reason: 'never' });
    expect(g.light.doGenerateCalls).toHaveLength(0);
    expect(hitsNever('아무 말', [' '])).toBe(false);
  });

  it('카드 번호를 가리고, 모델의 판정을 따른다', async () => {
    const g = guard('none');
    expect(await checkOutbound(g.router, of('번호는 4111 1111 1111 1111 이야'))).toEqual({ ok: true, text: '번호는 [가림] 이야' });
    expect(JSON.stringify(g.light.doGenerateCalls[0]!.prompt)).not.toContain('4111');
    expect(await checkOutbound(guard('commit').router, of('그날 갈게'))).toEqual({ ok: false, reason: 'commit' });
  });

  it('막는 판정은 생각을 켠 호출로 한 번 더 본다', async () => {
    const overruled = guard('commit', 'none');
    expect(await checkOutbound(overruled.router, of('저녁 예약 부탁드려요'))).toEqual({ ok: true, text: '저녁 예약 부탁드려요' });
    expect(overruled.light.doGenerateCalls).toHaveLength(2);
    expect(overruled.light.doGenerateCalls[1]!.providerOptions).toBeUndefined();

    const upheld = guard('commit', 'commit');
    expect(await checkOutbound(upheld.router, of('예약금은 바로 낼게요'))).toEqual({ ok: false, reason: 'commit' });
    expect(upheld.light.doGenerateCalls).toHaveLength(2);

    const passed = guard('none');
    await checkOutbound(passed.router, of('감사합니다'));
    expect(passed.light.doGenerateCalls).toHaveLength(1);
  });
});
