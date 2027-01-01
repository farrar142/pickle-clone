// PC 프로그램에도 묶인다. 파일을 읽는 모듈을 끌어오지 않는다.

/** 카드 번호의 검사 숫자. `digits` 는 숫자만이다. */
export function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}
