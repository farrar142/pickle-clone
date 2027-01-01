// 사용자의 말을 규칙에 대기 전의 맞춤. 번체 중국어의 전각·한자 숫자와 튀르키예어의 I 글자.

const DIGIT: Record<string, number> = { 零: 0, 一: 1, 壹: 1, 二: 2, 貳: 2, 兩: 2, 三: 3, 參: 3, 四: 4, 肆: 4, 五: 5, 伍: 5, 六: 6, 陸: 6, 七: 7, 柒: 7, 八: 8, 捌: 8, 九: 9, 玖: 9 };
const POWER: Record<string, number> = { 十: 10, 拾: 10, 百: 100, 佰: 100, 千: 1000, 仟: 1000 };
const ZH_NUMBER = new RegExp(`[${Object.keys(DIGIT).join('')}${Object.keys(POWER).join('')}萬]+(?=\\s*(?:元|塊|個|份|張|人|位|月|日|號|點))`, 'g');

function zhValue(text: string): number {
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const c of text) {
    if (c === '萬') {
      total += (section + digit || 1) * 10_000;
      section = digit = 0;
    } else if (c in POWER) {
      section += (digit || 1) * POWER[c]!;
      digit = 0;
    } else digit = DIGIT[c]!;
  }
  return total + section + digit;
}

/** 전각 글자를 반각으로, 단위 앞의 한자 숫자를 아라비아 숫자로. */
export const saidDigits = (text: string): string => text.normalize('NFKC').replace(ZH_NUMBER, (n) => String(zhValue(n)));

/** `İ`·`I`·`ı` 를 `i` 하나로 본다. 대소문자를 가리지 않는 규칙에 대기 전에만 쓴다. */
export const foldI = (text: string): string => text.replace(/[İIı]/g, 'i');
