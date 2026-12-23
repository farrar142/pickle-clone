import { translateErrors } from './errors.js';
import { ExprSyntaxError, parseExpression, parseTemplate } from './expr/index.js';
import { validateBundleSchema } from './schemas.js';

export interface BundleNode {
  type: string;
  visible?: string;
  forEach?: string;
  as?: string;
  children?: BundleNode[];
  fallback?: BundleNode;
  [prop: string]: unknown;
}

export interface Bundle {
  schema: 1;
  name: string;
  version: number;
  root: BundleNode;
  scripts?: unknown;
}

export interface BundleIssue {
  path: string;
  message: string;
}

export type BundleValidation = { ok: true; bundle: Bundle } | { ok: false; issues: BundleIssue[] };

export const KNOWN_TYPES = ['Column', 'Row', 'Card', 'Text', 'Icon', 'Spacer', 'Divider', 'Progress', 'FileCard', 'Button', 'SecretForm', 'Takeover', 'PeerActions', 'PendingActions'] as const;
export const isKnownType = (t: unknown): boolean => typeof t === 'string' && (KNOWN_TYPES as readonly string[]).includes(t);

/** 식이 아니라 값 그대로인 문자열 속성. */
export const LITERAL_KEYS = new Set(['type', 'as', 'style', 'align', 'action']);
/** 노드를 풀 때 속성으로 넘기지 않는 구조 키. */
export const STRUCTURAL_KEYS = new Set(['type', 'visible', 'forEach', 'as', 'fallback', 'children']);

function checkValue(v: unknown, path: string, issues: BundleIssue[]): void {
  if (typeof v === 'string') {
    try {
      parseTemplate(v);
    } catch (e) {
      if (!(e instanceof ExprSyntaxError)) throw e;
      issues.push({ path, message: e.message });
    }
  } else if (Array.isArray(v)) {
    v.forEach((x, i) => checkValue(x, `${path}/${i}`, issues));
  } else if (v && typeof v === 'object') {
    for (const [k, x] of Object.entries(v)) if (!LITERAL_KEYS.has(k)) checkValue(x, `${path}/${k}`, issues);
  }
}

function checkNode(node: BundleNode, path: string, issues: BundleIssue[]): void {
  if (node.fallback) checkNode(node.fallback, `${path}/fallback`, issues);
  // 모르는 type 은 앱이 건너뛰므로 안쪽 식은 보지 않는다(fallback 만 본다).
  if (!isKnownType(node.type)) return;
  for (const key of ['visible', 'forEach'] as const) {
    const src = node[key];
    if (typeof src !== 'string') continue;
    try {
      parseExpression(src);
    } catch (e) {
      if (!(e instanceof ExprSyntaxError)) throw e;
      issues.push({ path: `${path}/${key}`, message: e.message });
    }
  }
  for (const [k, v] of Object.entries(node)) {
    if (STRUCTURAL_KEYS.has(k) || LITERAL_KEYS.has(k)) continue;
    checkValue(v, `${path}/${k}`, issues);
  }
  node.children?.forEach((c, i) => checkNode(c, `${path}/children/${i}`, issues));
}

/** 번들을 낼 때 검사한다: JSON 스키마 + 모든 식의 문법. 하나라도 틀리면 거부. */
export function validateBundle(input: unknown): BundleValidation {
  if (!validateBundleSchema(input)) {
    return { ok: false, issues: translateErrors(validateBundleSchema.errors) };
  }
  const bundle = input as unknown as Bundle;
  const issues: BundleIssue[] = [];
  checkNode(bundle.root, '/root', issues);
  return issues.length ? { ok: false, issues } : { ok: true, bundle };
}
