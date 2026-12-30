// 글의 폭을 글자 크기의 배수로 어림한다. 슬라이드 나누기와 엑셀 열 너비에 쓴다.

const WIDE = /[ᄀ-ᇿ⺀-鿿가-힣豈-﫿＀-｠￠-￦]|\p{Extended_Pictographic}/u;

export const emOf = (char: string): number => (WIDE.test(char) ? 1 : /[ .,:;!|'()ilI\[\]]/.test(char) ? 0.3 : /[MWmw@%]/.test(char) ? 0.9 : /[A-Z0-9]/.test(char) ? 0.65 : 0.55);

export const widthOf = (text: string): number => [...text].reduce((sum, c) => sum + emOf(c), 0);

/** 폭 `em` 안에서 접었을 때의 줄들. 띄어쓰기에서 끊고, 없으면 글자에서 끊는다. */
export function wrap(text: string, em: number): string[] {
  return text.split('\n').flatMap((paragraph) => {
    const lines: string[] = [];
    let line: string[] = [];
    let width = 0;
    for (const char of paragraph) {
      if (width + emOf(char) > em && line.length) {
        const space = line.lastIndexOf(' ');
        const cut = char !== ' ' && space > 0 ? space + 1 : line.length;
        lines.push(line.slice(0, cut).join(''));
        line = line.slice(cut);
        width = widthOf(line.join(''));
      }
      line.push(char);
      width += emOf(char);
    }
    lines.push(line.join(''));
    return lines;
  });
}

/** 열마다 가장 긴 칸에 비례해 `total` 을 나눈다. 좁은 열도 `min` 은 준다. */
export function columnWidths(rows: Array<Array<string | number>>, total: number, min: number): number[] {
  const count = Math.max(...rows.map((r) => r.length));
  const want = Array.from({ length: count }, (_, i) => Math.min(30, Math.max(2, ...rows.map((r) => widthOf(String(r[i] ?? ''))))));
  const floor = Math.min(min, total / count);
  const sum = want.reduce((a, b) => a + b, 0);
  return want.map((w) => floor + ((total - floor * count) * w) / sum);
}
