import { isKnownType, STRUCTURAL_KEYS, type Bundle, type BundleNode } from './bundle.js';
import {
  evalExpression,
  evalTemplate,
  ExprSyntaxError,
  ExprTypeError,
  isTruthy,
  parseTemplate,
  type Scope,
  type Value,
} from './expr/index.js';

export interface ResolvedNode {
  type: string;
  children?: ResolvedNode[];
  [prop: string]: unknown;
}

export interface ResolveInput {
  state: Value;
  now: string;
}

function resolveValue(v: unknown, scope: Scope): unknown {
  if (typeof v === 'string') return evalTemplate(parseTemplate(v), scope);
  if (Array.isArray(v)) return v.map((x) => resolveValue(x, scope));
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'action' ? x : resolveValue(x, scope)]));
  }
  return v;
}

/**
 * 노드 하나를 그릴 모양으로 푼다(앱 해석기가 같은 결과를 내야 한다).
 * 숨김(null): visible 거짓, 식 오류, 모르는 type(fallback 없음). 식 오류는 그 노드와 아래를 통째로 숨긴다.
 */
export function resolveNode(node: BundleNode, scope: Scope): ResolvedNode | null {
  if (!isKnownType(node.type)) return node.fallback ? resolveNode(node.fallback, scope) : null;
  try {
    if (node.visible !== undefined && !isTruthy(evalExpression(node.visible, scope))) return null;
    const out: ResolvedNode = { type: node.type };
    for (const [k, v] of Object.entries(node)) {
      if (!STRUCTURAL_KEYS.has(k)) out[k] = resolveValue(v, scope);
    }
    if (node.children) {
      const kids: ResolvedNode[] = [];
      const push = (s: Scope) => {
        for (const c of node.children ?? []) {
          const r = resolveNode(c, s);
          if (r) kids.push(r);
        }
      };
      if (node.forEach !== undefined) {
        const list = evalExpression(node.forEach, scope);
        if (list !== null) {
          if (!Array.isArray(list)) throw new ExprTypeError('forEach 는 배열이어야 한다');
          list.forEach((item, index) => {
            const s: Scope = { ...scope, item, index };
            if (node.as) s[node.as] = item;
            push(s);
          });
        }
      } else push(scope);
      out.children = kids;
    }
    return out;
  } catch (e) {
    if (e instanceof ExprSyntaxError || e instanceof ExprTypeError) return null;
    throw e;
  }
}

/** 번들 하나를 상태·현재 시각으로 푼다. 모르는 schema 번호는 null(건너뜀). */
export function resolveBundle(bundle: { schema: number; root: BundleNode } | Bundle, input: ResolveInput): ResolvedNode | null {
  if (bundle.schema !== 1) return null;
  return resolveNode(bundle.root, { state: input.state, now: input.now });
}
