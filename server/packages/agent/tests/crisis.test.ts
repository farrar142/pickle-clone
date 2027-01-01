import { describe, expect, it } from 'vitest';
import { buildPeerContext, buildPhoneContext, buildRealPhoneContext, buildSystemPrompt, crisisSentence } from '../src/index.js';

const chat = { userName: '지은', pickleName: '피클' };
const errand = { ownerName: '지은', pickleName: '피클', alias: '민수', level: 'friend', note: '', never: [], facts: [], quote: '', messages: [], answers: [], rejections: [], allowed: [] };
const call = { pickleName: '피클', ownerName: '지은', label: '민수', purpose: '안부', terms: '', disclose: [], facts: [], note: '', lines: [] };
const shop = { pickleName: '피클', ownerName: '지은', label: '가게', kind: 'inquiry', purpose: '영업시간', terms: '', existing: '', disclose: [], myNumber: null, today: '2027-01-01', lines: [] };

describe('자살·자해 이야기 규칙', () => {
  it.each([
    ['ko', '109'],
    ['en', '988'],
    ['ja', '0120-061-338'],
    ['zh-Hant', '1925'],
    ['tr', '112'],
  ] as const)('사는 나라를 모르면 말의 언어(%s)로 고른다', (language, number) => {
    expect(crisisSentence(language)).toContain(number);
  });

  it('사는 나라를 알면 말의 언어보다 먼저이고, 모르는 번호는 지어내지 않는다', () => {
    expect(crisisSentence('ko', 'US')).toContain('988');
    expect(crisisSentence('ja', 'KR')).toContain('109');
    expect(crisisSentence('ko', 'FR')).not.toMatch(/\d/);
  });

  it('대화·작업·남의 피클·통화가 같은 규칙을 쓴다', () => {
    const rule = crisisSentence('ko', 'KR');
    expect(buildSystemPrompt(chat as never)).toContain(rule);
    expect(buildSystemPrompt({ ...chat, peerRequest: '부탁', computer: true, country: 'KR' } as never)).toContain(rule);
    for (const built of [buildPeerContext({ ...errand, country: 'KR' } as never), buildPhoneContext({ ...call, country: 'KR' } as never), buildRealPhoneContext({ ...shop, country: 'KR' } as never)]) expect(built.system).toContain(rule);
    const turkish = buildSystemPrompt({ ...chat, said: 'tr' } as never);
    expect(turkish).toContain(crisisSentence('tr'));
    expect(turkish).not.toContain('자살·자해');
  });
});
