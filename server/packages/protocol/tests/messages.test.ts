import { describe, expect, it } from 'vitest';
import { ExprSyntaxError, parseExpression, parseTemplate, validateBundle } from '../src/index.js';

const wrap = (root: unknown) => ({ schema: 1, name: 't', version: 1, root });
const messages = (b: unknown) => {
  const r = validateBundle(b);
  return r.ok ? [] : r.issues.map((i) => `${i.path} ${i.message}`);
};

describe('번들 검증 오류 문구', () => {
  it('모르는 속성 이름을 보여 주고 then schema 같은 잡음이 없다', () => {
    const m = messages(wrap({ type: 'Divider', color: 'red' }));
    expect(m).toEqual(['/root 모르는 속성: color']);
  });
  it('필수 속성·허용 값을 한국어로 알린다', () => {
    expect(messages(wrap({ type: 'Text' }))).toEqual(['/root 필수 속성이 없다: text']);
    expect(messages(wrap({ type: 'Text', text: 'x', style: 'huge' }))).toEqual([
      '/root/style 허용되는 값이 아니다("title", "body", "caption", "negative", "amount", "resultAnswered", "resultOk", "resultNo", "resultFail", "link", "number")',
    ]);
  });
  it('어느 오류에도 영어 ajv 문구가 남지 않는다', () => {
    const m = messages(wrap({ type: 'Card', children: [{ type: 'Text' }], onTap: { action: 'x' } })).join('\n');
    expect(m).not.toMatch(/must |schema/);
  });
});

describe('식 오류 위치', () => {
  it('식의 몇 번째 글자인지 알린다', () => {
    expect(() => parseExpression('1 + * 2')).toThrow('(5번째 글자)');
  });
  it('닫히지 않은 따옴표는 여는 위치를 알린다', () => {
    expect(() => parseExpression("a == 'abc")).toThrow("작은따옴표 문자열이 닫히지 않았다(여는 따옴표) (6번째 글자)");
  });
  it('템플릿은 문자열 전체 기준 위치를 쓴다', () => {
    try {
      parseTemplate('ab {{ 1 + }}');
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ExprSyntaxError);
      expect((e as ExprSyntaxError).pos).toBe(10);
    }
  });
  it('닫히지 않은 {{ 는 시작 위치를 알린다', () => {
    expect(() => parseTemplate('ab {{ x')).toThrow('(4번째 글자)');
  });
});
