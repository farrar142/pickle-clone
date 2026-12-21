import type { ErrorObject } from 'ajv';

export interface SchemaIssue {
  path: string;
  message: string;
}

// 하위 오류를 이미 보여 주므로 따로 알리지 않는 묶음 오류.
const NOISE_KEYWORDS = new Set(['if', 'oneOf', 'anyOf', 'allOf', 'not']);

function describe(e: ErrorObject): string {
  const p = e.params as Record<string, unknown>;
  switch (e.keyword) {
    case 'required':
      return `필수 속성이 없다: ${String(p.missingProperty)}`;
    case 'additionalProperties':
      return `모르는 속성: ${String(p.additionalProperty)}`;
    case 'unevaluatedProperties':
      return `모르는 속성: ${String(p.unevaluatedProperty)}`;
    case 'enum':
      return `허용되는 값이 아니다(${(p.allowedValues as unknown[]).map((v) => JSON.stringify(v)).join(', ')})`;
    case 'const':
      return `값은 ${JSON.stringify(p.allowedValue)} 이어야 한다`;
    case 'type':
      return `타입은 ${Array.isArray(p.type) ? (p.type as string[]).join('|') : String(p.type)} 이어야 한다`;
    case 'minimum':
      return `${String(p.limit)} 이상이어야 한다`;
    case 'minLength':
      return `${String(p.limit)}글자 이상이어야 한다`;
    case 'minItems':
      return `${String(p.limit)}개 이상이어야 한다`;
    case 'pattern':
      return `형식이 맞지 않는다(${String(p.pattern)})`;
    case 'format':
      return `${String(p.format)} 형식이 아니다`;
    default:
      return e.message ?? e.keyword;
  }
}

/** ajv 오류를 한국어 문장으로 바꾸고, 묶음 오류·같은 자리 중복을 없앤다. */
export function translateErrors(errors: ErrorObject[] | null | undefined): SchemaIssue[] {
  const seen = new Set<string>();
  const out: SchemaIssue[] = [];
  for (const e of errors ?? []) {
    if (NOISE_KEYWORDS.has(e.keyword)) continue;
    const issue = { path: e.instancePath || '/', message: describe(e) };
    const key = `${issue.path}|${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
  }
  return out;
}
