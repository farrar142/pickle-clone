/**
 * 서명·해시에 쓰는 JSON 꼴. TypeScript(PC·서버)와 Kotlin(앱)이 같은 바이트를 내야 한다.
 *
 * - 객체의 키는 UTF-16 코드 단위 순서(Kotlin `String.compareTo` 와 같다)로 놓고, 값이 `undefined` 인 키는 뺀다.
 * - 공백이 없다. 글은 `"` `\` 와 U+0020 미만만 바꾼다(`\b \t \n \f \r`, 나머지는 `\u00xx` 소문자). `/`·한글·U+2028 은 그대로다.
 * - 수는 안전한 정수만. 짝 없는 surrogate 가 든 글은 만들지 않는다.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean') return String(value);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new CanonicalError(`정수가 아니다: ${value}`);
    return String(value);
  }
  if (typeof value === 'string') {
    if (!value.isWellFormed()) throw new CanonicalError('짝 없는 surrogate 가 들었다');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const o = value as Record<string, unknown>;
    const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
    return `{${keys.map((k) => `${canonicalJson(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  throw new CanonicalError(`JSON 으로 쓸 수 없다: ${typeof value}`);
}

export class CanonicalError extends Error {}
