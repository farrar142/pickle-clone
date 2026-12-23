import { describe, expect, it } from 'vitest';
import { HUMAN_STEP_GUIDE, TAKEOVER_GUIDES, buildSystemPrompt, parseTakeoverInput, takeoverToolSet, titleSource } from '../src/index.js';

const base = { userName: 'a', pickleName: 'b', computer: true };

describe('request_takeover', () => {
  it('까닭은 한 줄 1~100자다', () => {
    expect(parseTakeoverInput({ reason: ' 캡차를\n풀어 주세요 ' })).toEqual({ ok: true, value: { reason: '캡차를 풀어 주세요' } });
    expect(parseTakeoverInput({ reason: '가'.repeat(100) }).ok).toBe(true);
    for (const input of [{}, { reason: '  ' }, { reason: '가'.repeat(101) }, { reason: 1 }, null]) expect(parseTakeoverInput(input).ok).toBe(false);
    expect(Object.keys(takeoverToolSet())).toEqual(['request_takeover']);
  });

  it('넘길 수 있으면 비밀 보관이 꺼져 있어도 지침이 들어가고 옛 캡차 문장을 뺀다', () => {
    const off = buildSystemPrompt({ ...base, takeover: true });
    const on = buildSystemPrompt({ ...base, takeover: true, vault: { secrets: [] } });
    for (const p of [off, on]) {
      for (const g of TAKEOVER_GUIDES) expect(p).toContain(g);
      expect(p).not.toContain(HUMAN_STEP_GUIDE);
    }
  });

  it('넘길 수 없거나 대화 차례면 지금 문장 그대로다', () => {
    for (const ctx of [{ ...base, vault: { secrets: [] } }, { ...base, takeover: true, settingTools: true, vault: { secrets: [], turn: true } }]) {
      const p = buildSystemPrompt(ctx);
      expect(p).toContain(HUMAN_STEP_GUIDE);
      expect(p).not.toContain('request_takeover 를 부른다');
    }
  });

  it('제목 재료에는 도구 이름 대신 사람 말이 들어간다', () => {
    const source = titleSource(['주문해 줘'], [{ name: 'request_takeover', input: { reason: '캡차' } }]);
    expect(source).toContain('화면을 직접 해 달라고 여쭙기');
    expect(source).not.toContain('request_takeover');
  });
});
