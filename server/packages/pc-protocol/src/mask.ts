/** 명령에 넣은 비밀 값을 결과에서 가린다(명세 21 §9): 원문·base64·URL·hex. 명령이 값을 바꿔 내면 남는다. */
export const SECRET_MASK = '[가림]';

function forms(value: string): string[] {
  const out = new Set<string>([value, value.replace(/\r\n/g, '\n'), value.trim()]);
  const utf8 = Buffer.from(value, 'utf8');
  for (const bytes of [utf8, Buffer.from(value, 'utf16le')]) {
    // 더 긴 글 속에 섞여 인코딩되면 앞뒤 글자가 달라진다: 세 가지 시작 자리에서 값만으로 정해지는 가운데를 가린다.
    for (let offset = 0; offset < 3; offset++) {
      const padded = Buffer.concat([Buffer.alloc(offset), bytes]).toString('base64');
      const core = padded.slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6));
      if (core.length >= 6) out.add(core).add(core.replaceAll('+', '-').replaceAll('/', '_'));
    }
    out.add(bytes.toString('base64')).add(bytes.toString('base64url'));
  }
  const url = encodeURIComponent(value.toWellFormed());
  const hex = utf8.toString('hex');
  out.add(url).add(url.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())).add(url.replaceAll('%20', '+'));
  out.add(hex).add(hex.toUpperCase());
  return [...out].filter(Boolean);
}

/** 긴 꼴부터 가린다. */
export function secretMasker(values: readonly string[]): (text: string) => string {
  const all = [...new Set(values.flatMap(forms))].sort((a, b) => b.length - a.length);
  return (text) => all.reduce((out, form) => out.replaceAll(form, SECRET_MASK), text);
}
