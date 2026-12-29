// 검색 결과 줄의 글(명세 16 §4). 가린 뒤에 자른다: 자른 뒤에 가리면 번호의 일부가 남는다.
const BEFORE = 20;
const LENGTH = 80;

export function maskSecrets(text: string): string {
  return (
    text
      // 「비밀번호·암호·인증번호」 바로 뒤의 값. 값은 영문·숫자가 든 것만 본다(「비밀번호 바꿔 줘」는 그대로).
      .replace(/((?:비밀\s*번호|암호|인증\s*번호)\s*(?:(?:는|은|이|가|를|을)(?![0-9A-Za-z]))?\s*(?:[:=：]|->)?\s*["'「]?)[!-~]*[0-9A-Za-z][!-~]*/g, '$1••••')
      // `-`·공백을 사이에 둔 10자리 이상 숫자.
      .replace(/\d(?:[- ]?\d){9,}/g, '••••')
  );
}

/** 첫 낱말 앞뒤 한 줄. 낱말이 없거나 가려졌으면 앞에서부터. */
export function snippetOf(text: string, words: string[]): string {
  const line = maskSecrets(text.normalize('NFC')).replace(/\s+/g, ' ').trim();
  const found = words[0] ? line.toLowerCase().indexOf(words[0].toLowerCase()) : -1;
  const start = Math.max(0, found - BEFORE);
  const end = start + LENGTH;
  return `${start > 0 ? '…' : ''}${line.slice(start, end)}${end < line.length ? '…' : ''}`;
}
