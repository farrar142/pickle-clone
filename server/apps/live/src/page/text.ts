// textarea 의 직전 값과 달라진 부분만 Backspace 와 새 글자로 바꾼다(IME 조합 중인 글자도 이렇게 바뀐다).

export function textDiff(before: string, after: string): { erase: number; insert: string[] } {
  const a = [...before];
  const b = [...after];
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same++;
  return { erase: a.length - same, insert: b.slice(same) };
}
