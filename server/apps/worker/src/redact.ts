/** 객체 안의 모든 글을 [redact] 에 거친다(도구 입력·카드 내용). */
export async function redactDeep<T>(value: T, redact: (text: string) => Promise<string>): Promise<T> {
  if (typeof value === 'string') return (await redact(value)) as T;
  if (Array.isArray(value)) return (await Promise.all(value.map((v) => redactDeep(v, redact)))) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([k, v]) => [k, await redactDeep(v, redact)]))) as T;
}
