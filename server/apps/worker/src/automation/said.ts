// 부탁이 든 사용자의 말에서 서버가 직접 읽는 것(명세 11 §4). 모델이 고른 quotes 가 조건을 빠뜨려도 여기서 본다.

/** 한 말에 함께 든 부탁을 가르는 곳. */
const BREAK = /(?<=알려 ?줘|알려 ?주고|해 ?줘|해 ?주고|봐 ?줘|봐 ?주고)|[.?!。\n]+(?=\s|$)|,? ?그리고 /;

/**
 * [quotes] 가 든 말에서 이 부탁의 것일 수 있는 조각. [mine] 이 없고 [others] 가 있는 조각은 다른 부탁이다
 * (「3만원 밑이면 알려주고 은행 메일 오면 알려줘」의 앞쪽).
 */
export function requestText(said: readonly string[], quotes: unknown, mine: RegExp, others: RegExp): string {
  const list = (Array.isArray(quotes) ? quotes : []).filter((q): q is string => typeof q === 'string' && q.trim() !== '');
  return said
    .filter((s) => list.some((q) => s.includes(q.trim())))
    .flatMap((s) => s.split(BREAK))
    .filter((part) => mine.test(part) || !others.test(part))
    .join('\n');
}

const COUNTS = ['한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열', '열한', '열두'];
const INTERVAL = new RegExp(`(?<![\\d가-힣])(\\d{1,3}|${[...COUNTS].reverse().join('|')}) ?(분|시간) ?(?:마다|간격|에 한 ?번)`);

/** 「30분마다」의 간격(ms). 말하지 않았으면 undefined. */
export function saidInterval(text: string): number | undefined {
  const m = INTERVAL.exec(text);
  if (!m) return undefined;
  const n = COUNTS.includes(m[1]!) ? COUNTS.indexOf(m[1]!) + 1 : Number(m[1]);
  return n * (m[2] === '분' ? 60_000 : 3_600_000);
}

/** 한 번만 알려 달라는 뜻의 말. */
const ONCE = /(한|1) ?번(만| 알려 ?주?면| 오면)|딱 (한|1) ?번|일회|처음 (것|한 ?번)만|(알려 ?주?면|오면) ?(끝|그만)/;
export const saidOnce = (text: string): boolean => ONCE.test(text);

/** [quotes] 를 빼면 [userText] 에 남는 말이 없다: 다른 부탁이나 질문이 없다. */
export function quotesCover(quotes: unknown, userText: string): boolean {
  const list = (Array.isArray(quotes) ? quotes : []).filter((q): q is string => typeof q === 'string' && q.trim() !== '');
  return list.reduce((rest, q) => rest.replace(q.trim(), ''), userText).replace(/[\s.,!?~。…ㅋㅎ]+/g, '') === '';
}
