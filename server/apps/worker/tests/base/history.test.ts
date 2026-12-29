import type { ModelMessage } from 'ai';
import { describe, expect, it } from 'vitest';
import { resumeNotice, shrinkHistory, asOfHandoff } from '../../src/base/history.js';

const toolResult = (id: string, output: unknown) => ({ role: 'tool', content: [{ type: 'tool-result', toolCallId: id, toolName: 'browser_read', output }] }) as unknown as ModelMessage;
const text = (value: string) => ({ type: 'text', value });
const outputs = (ms: ModelMessage[]) => ms.flatMap((m) => (m.role === 'tool' ? (m.content as unknown as Array<{ output: { type: string; value: string } }>).map((p) => p.output) : []));

describe('이어갈 이력 줄이기', () => {
  it('이미지는 빼고, 긴 결과는 최근 두 개를 빼고 2,000자만 남긴다. 원본은 그대로다', () => {
    const long = 'a'.repeat(5_000);
    const image = { type: 'content', value: [{ type: 'text', text: '화면' }, { type: 'file', data: { type: 'data', data: 'QUJD' }, mediaType: 'image/png' }] };
    const source = [{ role: 'user', content: '주문해 줘' } as ModelMessage, toolResult('a', text(long)), toolResult('b', image), toolResult('c', text(long)), toolResult('d', text(long))];
    const out = shrinkHistory(source);
    expect(JSON.stringify(out)).not.toContain('QUJD');
    expect(outputs(out).map((o) => o.value.length)).toEqual([2_000, 2, 5_000, 5_000]);
    expect(JSON.stringify(source)).toContain('QUJD');
  });

  it('상한을 넘으면 오래된 도구 결과부터 (줄임)으로 바꾼다', () => {
    const source = Array.from({ length: 5 }, (_, i) => toolResult(`t${i}`, text(String(i).repeat(1_900))));
    const out = shrinkHistory(source, 6_000);
    expect(Buffer.byteLength(JSON.stringify(out))).toBeLessThanOrEqual(6_000);
    expect(outputs(out).map((o) => o.value === '(줄임)')).toEqual([true, true, true, false, false]);
  });

  it('결과를 다 줄여도 넘으면 도구 입력의 긴 글을 줄인다', () => {
    const call = { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'w', toolName: 'file_write', input: { path: 'a.md', content: 'x'.repeat(9_000) } }] } as ModelMessage;
    expect(JSON.stringify(shrinkHistory([call], 1_000))).toContain('"content":"(줄임)"');
  });
});

describe('재개 안내', () => {
  it('한 일을 순서대로 적고 마지막으로 연 주소를 알린다', () => {
    expect(resumeNotice([])).toContain('결과가 달라지지 않으면 답에서 말하지 않고');
    const note = resumeNotice([
      { tool: 'browser_open', label: '가게를 열었어요', input: { url: 'http://shop/' } },
      { tool: 'browser_open', label: '장바구니를 열었어요', input: { url: 'http://shop/cart' } },
      { tool: 'browser_click', label: '눌렀어요', input: { ref: 'e1' } },
    ]);
    expect(note).toContain('가게를 열었어요 (http://shop/) → 장바구니를 열었어요 (http://shop/cart) → 눌렀어요');
    expect(note).toContain('마지막으로 보던 주소: http://shop/cart');
    expect(note).toContain('같은 허락을 다시 묻지 않는다');
  });
});

describe('넘겨받은 이력', () => {
  it('맡을 때 안 끝났던 카드 상태를 지금 것처럼 두지 않는다(#307)', () => {
    const lines = '[입력 카드] 인증번호 shop.example — 입력을 기다리는 중\n[기록] 작업 「차 주문」 — 진행 중. 컴퓨터 도구로 한 일: 열기\n[기록] 작업 「꽃 주문」 — 완료';
    const [assistant, user] = asOfHandoff([{ role: 'assistant', content: lines }, { role: 'user', content: lines }]);
    expect(assistant!.content).toBe(lines.replace('입력을 기다리는 중', '이 일을 맡을 때는 안 끝났음(지금 상태는 다를 수 있음)').replace('진행 중', '이 일을 맡을 때는 안 끝났음(지금 상태는 다를 수 있음)'));
    expect(user!.content).toBe(lines);
  });
});
