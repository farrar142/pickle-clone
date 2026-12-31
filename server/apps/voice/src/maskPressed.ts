// 키패드로 누른 값은 상대가 되읽어도 남기지 않는다(명세 21 §9).

/** 받아 적은 글에 숫자 대신 올 수 있는 말. */
const SPOKEN: Record<string, string> = {
  0: '0|영|공|빵',
  1: '1|일|하나',
  2: '2|이|둘',
  3: '3|삼|셋',
  4: '4|사|넷',
  5: '5|오|다섯',
  6: '6|육|륙|여섯',
  7: '7|칠|일곱',
  8: '8|팔|여덟',
  9: '9|구|아홉',
  '*': '\\*|별표|별',
  '#': '#|샵|우물 ?정자?',
};

/** 이보다 짧은 값은 말로 읽은 꼴까지 가리면 아무 말이나 가려진다. */
const WORDS_FROM = 4;

export function maskPressed(text: string, values: readonly string[]): string {
  let out = text;
  for (const value of values) {
    // 끝의 `#`·`*` 는 되읽을 때 빠진다.
    for (const v of new Set([value, value.replace(/[*#]+$/, '')])) {
      if (!v) continue;
      const pattern = [...v].map((c) => (v.length >= WORDS_FROM ? `(?:${SPOKEN[c]})` : c.replace(/[*#]/, '\\$&'))).join('[\\s,.·-]*');
      out = out.replace(new RegExp(pattern, 'g'), '[가림]');
    }
  }
  return out;
}
