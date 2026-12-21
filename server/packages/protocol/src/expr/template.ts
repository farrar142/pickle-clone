import type { Expr, Value } from './ast.js';
import { ExprSyntaxError } from './ast.js';
import { evaluate, stringify, type Scope } from './eval.js';
import { parseExpression } from './parser.js';

export type Template = { parts: (string | Expr)[] };

/** 문자열 속성을 `{{ 식 }}` 조각으로 나눈다. 식 안의 작은따옴표 문자열은 `}}` 를 가려 준다. */
export function parseTemplate(src: string): Template {
  const parts: (string | Expr)[] = [];
  let i = 0;
  let lit = '';
  while (i < src.length) {
    if (src.startsWith('{{', i)) {
      let j = i + 2;
      let inStr = false;
      let closed = false;
      while (j < src.length) {
        const c = src[j]!;
        if (inStr) {
          if (c === '\\') j++;
          else if (c === "'") inStr = false;
        } else if (c === "'") inStr = true;
        else if (src.startsWith('}}', j)) {
          closed = true;
          break;
        }
        j++;
      }
      if (!closed) throw new ExprSyntaxError("'{{' 가 닫히지 않았다");
      if (lit) parts.push(lit);
      lit = '';
      parts.push(parseExpression(src.slice(i + 2, j)));
      i = j + 2;
    } else {
      lit += src[i];
      i++;
    }
  }
  if (lit || parts.length === 0) parts.push(lit);
  return { parts };
}

/** 문자열 전체가 `{{ … }}` 하나면 원래 타입을 유지하고, 아니면 글자로 이어 붙인다. */
export function evalTemplate(t: Template, scope: Scope): Value {
  const only = t.parts[0];
  if (t.parts.length === 1 && typeof only !== 'string' && only !== undefined) return evaluate(only, scope);
  return t.parts.map((p) => (typeof p === 'string' ? p : stringify(evaluate(p, scope)))).join('');
}

export function renderTemplate(src: string, scope: Scope): Value {
  return evalTemplate(parseTemplate(src), scope);
}
