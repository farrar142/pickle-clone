import { describe, expect, it } from 'vitest';
import {
  correctedNow,
  evalExpression,
  ExprSyntaxError,
  ExprTypeError,
  renderTemplate,
  type Scope,
  type Value,
} from '../src/index.js';
import { fixture } from './fixtures.js';

type Expect = Value | { error: 'syntax' | 'type' };
const isErr = (e: Expect): e is { error: 'syntax' | 'type' } =>
  typeof e === 'object' && e !== null && !Array.isArray(e) && 'error' in e;

function run(fn: () => Value): Expect {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ExprSyntaxError) return { error: 'syntax' };
    if (e instanceof ExprTypeError) return { error: 'type' };
    throw e;
  }
}

describe('식 fixtures', () => {
  const { cases } = fixture<{ cases: { name: string; expr: string; scope: Scope; expect: Expect }[] }>('expressions.json');
  it.each(cases)('$name', (c) => {
    const got = run(() => evalExpression(c.expr, c.scope));
    if (isErr(c.expect)) expect(got).toEqual(c.expect);
    else expect(got).toStrictEqual(c.expect);
  });
});

describe('템플릿 fixtures', () => {
  const { cases } = fixture<{ cases: { name: string; text: string; scope: Scope; expect: Expect }[] }>('templates.json');
  it.each(cases)('$name', (c) => {
    const got = run(() => renderTemplate(c.text, c.scope));
    if (isErr(c.expect)) expect(got).toEqual(c.expect);
    else expect(got).toStrictEqual(c.expect);
  });
});

describe('시간 보정 fixtures', () => {
  const clock = fixture<{
    cases: { name: string; serverTime: string; deviceAtHello: string; deviceNow: string; expectNow: string }[];
    withExpression: { serverTime: string; deviceAtHello: string; deviceNow: string; startedAt: string; expr: string; expect: string };
  }>('clock.json');
  it.each(clock.cases)('$name', (c) => {
    expect(correctedNow(c.serverTime, c.deviceAtHello, c.deviceNow)).toBe(c.expectNow);
  });
  it('보정한 now 로 경과 시간을 계산한다', () => {
    const w = clock.withExpression;
    const now = correctedNow(w.serverTime, w.deviceAtHello, w.deviceNow);
    expect(evalExpression(w.expr, { state: { startedAt: w.startedAt }, now })).toBe(w.expect);
  });
});
