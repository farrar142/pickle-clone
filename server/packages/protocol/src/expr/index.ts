export * from './ast.js';
export { parseExpression, FUNCTION_ARITY } from './parser.js';
export { evaluate, isTruthy, stringify, type Scope } from './eval.js';
export { parseTemplate, evalTemplate, renderTemplate, type Template } from './template.js';

import type { Value } from './ast.js';
import { evaluate, type Scope } from './eval.js';
import { parseExpression } from './parser.js';

/** 식 문자열을 파싱해 바로 계산한다(`visible`·`forEach` 처럼 `{{ }}` 없는 식 전체). */
export function evalExpression(src: string, scope: Scope): Value {
  return evaluate(parseExpression(src), scope);
}

/** 앱의 `now` 보정: 폰 시계와 hello 의 serverTime 차이만큼 밀어 서버 시각으로 맞춘다. */
export function correctedNow(serverTime: string, deviceAtHello: string, deviceNow: string): string {
  const offset = Date.parse(serverTime) - Date.parse(deviceAtHello);
  return new Date(Date.parse(deviceNow) + offset).toISOString();
}
