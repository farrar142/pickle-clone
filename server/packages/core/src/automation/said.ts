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

/** 매번 알려 달라는 뜻의 말. */
export const saidEvery = (text: string): boolean => /매번|계속|때마다|마다|올 때|생길 때/.test(text);

/** 조건을 다 풀자는 말. */
export const saidAll = (text: string): boolean => /전부|전체|모두|모든|상관 ?없|아무(거나|한테서)|(?<![가-힣])다 (알려|받|봐)/.test(text);

/** 값이 위로 넘을 때를 말했으면 true, 아래면 false, 둘 다 있거나 없으면 undefined. */
export function saidAbove(text: string): boolean | undefined {
  const up = /넘으면|넘어서면|넘어가면|이상|초과|위로|올라가면|올라서면|오르면|비싸지면|돌파/.test(text);
  const down = /밑|아래|이하|미만|내려가|내리면|떨어지|싸지면/.test(text);
  return up === down ? undefined : up;
}

const DAY_NAMES = '일월화수목금토';
/** 월요일부터 적는다. */
const ordered = (days: Iterable<number>): number[] => [...new Set(days)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
/** 모델이 준 요일 낱말. 배열이 아니거나 모르는 값이 있으면 undefined. */
export function exceptDaysOf(input: unknown): number[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const days = input.map((d) => (typeof d === 'string' ? DAY_NAMES.indexOf(d.replace(/요일$/, '')) : -1));
  return days.every((d) => d >= 0) ? ordered(days) : undefined;
}

const SKIP = '(?:빼고|빼 ?줘|빼(?![가-힣])|제외|말고|엔 (?:하지|말|쉬)|에는 (?:하지|말|쉬))';

/** 「주말 빼고」「화요일이랑 목요일은 제외」「평일에만」. 말하지 않았으면 빈 배열. */
export function saidExceptDays(text: string): number[] {
  const days = new Set<number>();
  if (/평일(에)?만/.test(text)) [0, 6].forEach((d) => days.add(d));
  if (/주말(에)?만/.test(text)) [1, 2, 3, 4, 5].forEach((d) => days.add(d));
  const phrase = new RegExp(`((?:(?:주말|[${DAY_NAMES}]요일)(?:이랑|하고|과|와|랑|,|·)? ?)+)(?:에는|엔|은|는)? ?${SKIP}`, 'g');
  for (const m of text.matchAll(phrase)) {
    if (m[1]!.includes('주말')) [0, 6].forEach((d) => days.add(d));
    for (const d of m[1]!.matchAll(/([일월화수목금토])요일/g)) days.add(DAY_NAMES.indexOf(d[1]!));
  }
  return ordered(days);
}

/** 일정 제목에서 빼라고 한 낱말: 「회식은 빼고」「점심 일정 제외」. 날·때를 말한 것은 낱말이 아니다. */
export function saidExcept(text: string): string[] {
  const out: string[] = [];
  const phrase = /([가-힣A-Za-z0-9]{2,}?)(?:이라는|라는)?(?: ?(?:일정|약속))?(?:은|는|을|를|건|것은|거는)? ?(?:빼고|빼 ?줘|빼(?![가-힣])|제외)/g;
  for (const m of text.matchAll(phrase)) {
    let word = m[1]!;
    if (/주말|요일|평일|오늘|내일|새벽|아침|오전|점심에|오후|저녁에|일정|약속|그거|이거|나머지|알림/.test(word)) continue;
    // 「주간 회의는 빼」의 「회의」만 빼면 모든 회의가 빠진다.
    const before = /([가-힣A-Za-z0-9]{2,}) $/.exec(text.slice(0, m.index))?.[1];
    if (/^(회의|미팅|모임)$/.test(word) && before && !/[은는면에고서줘]$/.test(before)) word = `${before} ${word}`;
    out.push(word);
  }
  return out;
}

const WHEN = String.raw`(?:\d{1,3} ?(?:분|시간|일|주일|주)(?: ?반)? ?(?:뒤|후|있다가?|이따가?|동안|만)|하루(?: ?동안|만)|이틀(?: ?동안|만)|일주일(?: ?동안|만)|(?:(?:오늘(?: ?하루)?|내일|모레|(?:(?:이번|다음) ?)?주말|(?:이번|다음) ?주(?!말)(?: ?[월화수목금토일]요일)?|[월화수목금토일]요일|\d{1,2}월 ?\d{1,2}일|새벽|아침|오전|점심|낮|오후|저녁|밤|자정|\d{1,2}시(?: ?\d{1,2}분| ?반)?) ?)+)`;
const RESUME = new RegExp(`(${WHEN} ?(?:에|부터|에는|쯤)? ?)(?:다시 ?(?:켜|알려|시작|해)|켜 ?(?:줘|주))`);
const RESUME_AFTER = new RegExp(`(${WHEN}(?: ?(?:동안|까지(?:만)?|만|은))?) ?(?:(?<= )[가-힣]{1,6} )?(?:알림 ?)?(?:은 ?)?(?:좀 )?(?:꺼 ?(?:둬|두|놔|놓|줘)|꺼(?![가-힣])|멈춰|중지|쉬어|조용)`);
const PAUSE = new RegExp(`(${WHEN} ?(?:에|에는|부터|쯤)) ?(?:(?<= )[가-힣]{1,6} )?(?:알림 ?)?(?:은 ?)?(?:좀 )?(?:꺼(?!지)|끄(?!지)|멈춰|중지|정지)`);

/** 때를 정해 켜거나 끄라는 말. */
export function saidSwitch(text: string): { resumeAt?: string; pauseAt?: string } {
  const pauseAt = PAUSE.exec(text)?.[1]?.trim();
  const after = pauseAt ? undefined : RESUME_AFTER.exec(text)?.[1]?.trim();
  // 「3시까지 꺼」는 그때 다시 켠다. 때만 있고 「동안·까지·만」이 없으면 다시 켤 때가 아니다.
  const resumeAt = RESUME.exec(text)?.[1]?.trim() ?? (after && /동안|까지|만$|하루|오늘/.test(after) ? after : undefined);
  return { ...(resumeAt ? { resumeAt } : {}), ...(pauseAt ? { pauseAt } : {}) };
}
