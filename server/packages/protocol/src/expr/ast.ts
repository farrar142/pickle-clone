export type Value = null | boolean | number | string | Value[] | { [key: string]: Value };

export type Expr =
  | { kind: 'lit'; value: null | boolean | number | string }
  | { kind: 'ident'; name: string }
  | { kind: 'member'; object: Expr; name: string }
  | { kind: 'index'; object: Expr; index: Expr }
  | { kind: 'call'; name: string; args: Expr[] }
  | { kind: 'not'; operand: Expr }
  | { kind: 'binary'; op: '||' | '&&' | '==' | '!=' | '<' | '<=' | '>' | '>=' | '+'; left: Expr; right: Expr }
  | { kind: 'ternary'; cond: Expr; then: Expr; else: Expr };

/** 문법 오류(번들을 낼 때 거부하고, 앱은 그 노드를 그리지 않는다). pos 는 0부터 센 글자 위치. */
export class ExprSyntaxError extends Error {
  readonly kind = 'syntax';
  constructor(
    readonly reason: string,
    readonly pos?: number,
  ) {
    super(pos === undefined ? reason : `${reason} (${pos + 1}번째 글자)`);
  }
}

/** 값의 타입이 맞지 않는 오류(실행 중). 앱은 그 노드를 그리지 않는다. */
export class ExprTypeError extends Error {
  readonly kind = 'type';
}
