import { ExprTypeError, type Expr, type Value } from './ast.js';
import { FUNCTIONS } from './funcs.js';

export type Scope = Record<string, Value>;

export function isTruthy(v: Value): boolean {
  return !(v === null || v === false || v === '' || v === 0);
}

/** 문자열 이음에 쓰는 글자 꼴: null 은 빈 문자열, 숫자·불리언은 그대로, 배열·객체는 타입 오류. */
export function stringify(v: Value): string {
  if (v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  throw new ExprTypeError('배열·객체는 글자로 바꿀 수 없다');
}

function isContainer(v: Value): v is Value[] | { [k: string]: Value } {
  return typeof v === 'object' && v !== null;
}

function member(obj: Value, key: string): Value {
  if (!isContainer(obj) || Array.isArray(obj)) return null;
  return Object.hasOwn(obj, key) ? (obj[key] as Value) : null;
}

function indexOf(obj: Value, idx: Value): Value {
  if (Array.isArray(obj)) {
    return typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 && idx < obj.length ? (obj[idx] as Value) : null;
  }
  if (isContainer(obj) && typeof idx === 'string') return member(obj, idx);
  return null;
}

function equals(a: Value, b: Value): boolean {
  if (a === null || b === null) return a === b;
  if (typeof a !== typeof b) return false;
  if (typeof a === 'object') return false; // 배열·객체끼리는 같지 않다
  return a === b;
}

function compare(op: '<' | '<=' | '>' | '>=', a: Value, b: Value): boolean {
  const ok = (typeof a === 'number' && typeof b === 'number') || (typeof a === 'string' && typeof b === 'string');
  if (!ok) return false;
  const x = a as number | string;
  const y = b as number | string;
  switch (op) {
    case '<': return x < y;
    case '<=': return x <= y;
    case '>': return x > y;
    default: return x >= y;
  }
}

export function evaluate(e: Expr, scope: Scope): Value {
  switch (e.kind) {
    case 'lit':
      return e.value;
    case 'ident':
      return Object.hasOwn(scope, e.name) ? (scope[e.name] as Value) : null;
    case 'member':
      return member(evaluate(e.object, scope), e.name);
    case 'index':
      return indexOf(evaluate(e.object, scope), evaluate(e.index, scope));
    case 'call': {
      const fn = FUNCTIONS[e.name];
      if (!fn) throw new ExprTypeError(`모르는 함수: ${e.name}`);
      return fn(...e.args.map((a) => evaluate(a, scope)));
    }
    case 'not':
      return !isTruthy(evaluate(e.operand, scope));
    case 'ternary':
      return isTruthy(evaluate(e.cond, scope)) ? evaluate(e.then, scope) : evaluate(e.else, scope);
    case 'binary': {
      if (e.op === '||') return isTruthy(evaluate(e.left, scope)) || isTruthy(evaluate(e.right, scope));
      if (e.op === '&&') return isTruthy(evaluate(e.left, scope)) && isTruthy(evaluate(e.right, scope));
      const a = evaluate(e.left, scope);
      const b = evaluate(e.right, scope);
      switch (e.op) {
        case '==': return equals(a, b);
        case '!=': return !equals(a, b);
        case '+':
          return typeof a === 'number' && typeof b === 'number' ? a + b : stringify(a) + stringify(b);
        default:
          return compare(e.op, a, b);
      }
    }
  }
}
