import { ExprSyntaxError, type Expr } from './ast.js';

type Tok = { pos: number } & (
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'id'; v: string }
  | { t: 'p'; v: string }
);

const PUNCT2 = ['&&', '||', '==', '!=', '<=', '>='];
const PUNCT1 = '()[].,?:!<>+';

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++;
    } else if (c === "'") {
      const start = i;
      let s = '';
      i++;
      for (;;) {
        if (i >= src.length) throw new ExprSyntaxError("작은따옴표 문자열이 닫히지 않았다(여는 따옴표)", start);
        const d = src[i]!;
        if (d === '\\') {
          const e = src[i + 1];
          if (e !== "'" && e !== '\\') throw new ExprSyntaxError('알 수 없는 이스케이프(\\\' 와 \\\\ 만 쓴다)', i);
          s += e;
          i += 2;
        } else if (d === "'") {
          i++;
          break;
        } else {
          s += d;
          i++;
        }
      }
      out.push({ t: 'str', v: s, pos: start });
    } else if (c >= '0' && c <= '9') {
      let j = i;
      while (j < src.length && src[j]! >= '0' && src[j]! <= '9') j++;
      if (src[j] === '.' && src[j + 1]! >= '0' && src[j + 1]! <= '9') {
        j++;
        while (j < src.length && src[j]! >= '0' && src[j]! <= '9') j++;
      }
      out.push({ t: 'num', v: Number(src.slice(i, j)), pos: i });
      i = j;
    } else if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j]!)) j++;
      out.push({ t: 'id', v: src.slice(i, j), pos: i });
      i = j;
    } else if (PUNCT2.includes(src.slice(i, i + 2))) {
      out.push({ t: 'p', v: src.slice(i, i + 2), pos: i });
      i += 2;
    } else if (PUNCT1.includes(c)) {
      out.push({ t: 'p', v: c, pos: i });
      i++;
    } else {
      throw new ExprSyntaxError(`알 수 없는 글자: ${c}`, i);
    }
  }
  return out;
}

/** 쓸 수 있는 함수와 인자 수. 목록에 없는 함수는 문법 오류다. */
export const FUNCTION_ARITY: Record<string, number> = {
  count: 1,
  last: 1,
  fmtElapsed: 2,
  fmtAgo: 2,
  fmtBytes: 1,
};

class Parser {
  private pos = 0;
  constructor(
    private readonly toks: Tok[],
    private readonly len: number,
  ) {}

  private at(): number {
    return this.toks[this.pos]?.pos ?? this.len;
  }

  private peekP(v: string): boolean {
    const t = this.toks[this.pos];
    return t?.t === 'p' && t.v === v;
  }
  private eatP(v: string): boolean {
    if (this.peekP(v)) {
      this.pos++;
      return true;
    }
    return false;
  }
  private expectP(v: string): void {
    if (!this.eatP(v)) throw new ExprSyntaxError(`'${v}' 가 필요하다`, this.at());
  }

  parseAll(): Expr {
    const e = this.expr();
    if (this.pos < this.toks.length) throw new ExprSyntaxError('식 뒤에 남는 것이 있다', this.at());
    return e;
  }

  private expr(): Expr {
    const cond = this.or();
    if (this.eatP('?')) {
      const a = this.expr();
      this.expectP(':');
      const b = this.expr();
      return { kind: 'ternary', cond, then: a, else: b };
    }
    return cond;
  }

  private binary(next: () => Expr, ops: string[]): Expr {
    let left = next();
    for (;;) {
      const t = this.toks[this.pos];
      if (t?.t === 'p' && ops.includes(t.v)) {
        this.pos++;
        left = { kind: 'binary', op: t.v as never, left, right: next() };
      } else return left;
    }
  }
  private or = (): Expr => this.binary(this.and, ['||']);
  private and = (): Expr => this.binary(this.eq, ['&&']);
  private eq = (): Expr => this.binary(this.rel, ['==', '!=']);
  private rel = (): Expr => this.binary(this.add, ['<', '<=', '>', '>=']);
  private add = (): Expr => this.binary(this.unary, ['+']);

  private unary = (): Expr => {
    if (this.eatP('!')) return { kind: 'not', operand: this.unary() };
    return this.primary();
  };

  private primary(): Expr {
    const t = this.toks[this.pos];
    if (!t) throw new ExprSyntaxError('식이 끝났다', this.len);
    if (t.t === 'num' || t.t === 'str') {
      this.pos++;
      return { kind: 'lit', value: t.v };
    }
    if (t.t === 'p') {
      if (t.v === '(') {
        this.pos++;
        const e = this.expr();
        this.expectP(')');
        return e;
      }
      throw new ExprSyntaxError(`뜻밖의 '${t.v}'`, t.pos);
    }
    this.pos++;
    if (t.v === 'true') return { kind: 'lit', value: true };
    if (t.v === 'false') return { kind: 'lit', value: false };
    if (t.v === 'null') return { kind: 'lit', value: null };
    if (this.peekP('(')) {
      this.pos++;
      const args: Expr[] = [];
      if (!this.peekP(')')) {
        do args.push(this.expr());
        while (this.eatP(','));
      }
      this.expectP(')');
      const arity = Object.hasOwn(FUNCTION_ARITY, t.v) ? FUNCTION_ARITY[t.v] : undefined;
      if (arity === undefined) throw new ExprSyntaxError(`모르는 함수: ${t.v}`, t.pos);
      if (args.length !== arity) throw new ExprSyntaxError(`${t.v} 는 인자가 ${arity}개다`, t.pos);
      return { kind: 'call', name: t.v, args };
    }
    let e: Expr = { kind: 'ident', name: t.v };
    for (;;) {
      if (this.eatP('.')) {
        const n = this.toks[this.pos];
        if (n?.t !== 'id') throw new ExprSyntaxError("'.' 뒤에는 이름이 온다", this.at());
        this.pos++;
        e = { kind: 'member', object: e, name: n.v };
      } else if (this.eatP('[')) {
        const index = this.expr();
        this.expectP(']');
        e = { kind: 'index', object: e, index };
      } else return e;
    }
  }
}

/** 식 하나를 파싱한다. 문법이 틀리면 ExprSyntaxError. */
export function parseExpression(src: string): Expr {
  return new Parser(lex(src), src.length).parseAll();
}
