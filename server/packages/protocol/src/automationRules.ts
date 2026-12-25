// 자동화의 주기 계산과 한 줄 조건(명세 11 §4). 순수 함수만 둔다.
import type { AutomationTrigger, CycleTrigger } from './automations.js';
import { nextOccurrence, wallTime } from './scheduleRule.js';

const HOUR = 60 * 60_000;

/** `after` 뒤의 첫 회차. `hours` 는 앞 회차(`from`)에서 간격을 센다. */
export function nextCycleAt(trigger: CycleTrigger, timeZone: string, after: Date, from: Date = after): Date {
  if (trigger.every === 'hours') {
    const step = trigger.hours * HOUR;
    const passed = Math.floor((after.getTime() - from.getTime()) / step);
    return new Date(from.getTime() + (Math.max(0, passed) + 1) * step);
  }
  let at = after;
  for (;;) {
    const next = nextOccurrence({ every: 'daily', time: trigger.time }, timeZone, at)!.at;
    const day = wallTime(next, timeZone).getUTCDay();
    if (day !== 0 && day !== 6) return next;
    at = next;
  }
}

/** 하루에 도는 가장 많은 횟수. 주기가 아니면 0. */
export function cycleRunsPerDay(trigger: AutomationTrigger): number {
  if (trigger.type !== 'cycle') return 0;
  return trigger.every === 'weekdays' ? 1 : Math.ceil(24 / trigger.hours);
}

const minutesText = (m: number): string => (m % 1440 === 0 ? `${m / 1440}일` : m % 60 === 0 ? `${m / 60}시간` : `${m}분`);

const hostOf = (url: string): string => URL.parse(url)?.hostname ?? '';

const TITLE_MAX = 30;
const short = (text: string): string => ([...text].length > TITLE_MAX ? `${[...text].slice(0, TITLE_MAX - 1).join('')}…` : text);
/** 주기 자동화의 말에서 고치면 어긋나는 것: 주소, 「평일마다 9시에」「두 시간마다」. */
const URL_IN_TEXT = /https?:\/\/[^\s「」]+/g;
const WHEN_IN_TEXT = /(?:평일|매일)(?:마다)?|(?:\d{1,2}|한|두|세|네) ?시간마다|(?:(?:아침|오전|낮|오후|저녁|밤) ?)?\d{1,2}시(?: ?\d{1,2}분)?(?:에)?/g;

/**
 * 말로 가리키는 짧은 이름. 주소와 조건 숫자를 넣지 않아 기준·시각을 고쳐도 어긋나지 않는다.
 * 부탁한 말 전체는 `instruction` 에 있다.
 */
export function automationTitle(t: AutomationTrigger, instruction: string): string {
  switch (t.type) {
    case 'cycle': {
      const what = instruction.replace(URL_IN_TEXT, ' ').replace(WHEN_IN_TEXT, ' ').replace(/\s+/g, ' ').trim();
      return short(what || '주기 알림');
    }
    case 'mail':
      return short(automationCondition(t));
    case 'calendar': {
      const what = t.words.length > 0 ? `${t.words.join(', ')} 일정` : '일정';
      return short(t.when === 'before' ? `${what} 미리 알림` : `${what} 변경`);
    }
    case 'web':
      return short(`${hostOf(t.url).replace(/^www\./, '')} · ${{ price: '값', stock: '재고', items: '새 글', text: '글' }[t.watch]}`);
  }
}

export function automationCondition(t: AutomationTrigger): string {
  switch (t.type) {
    case 'cycle':
      return t.every === 'weekdays' ? `평일 ${t.time}` : `${t.hours}시간마다`;
    case 'mail':
      return `${[...t.from, ...(t.about ? [t.about] : [])].join(', ') || '새'} 메일`;
    case 'calendar': {
      const what = t.words.length > 0 ? `${t.words.join(', ')} 일정` : '일정';
      return t.when === 'before' ? `${what} ${minutesText(t.minutes)} 전` : `${what}이 새로 잡히거나 바뀌면`;
    }
    case 'web': {
      const what = t.watch === 'price' ? (t.below ? `${t.below.toLocaleString('ko-KR')}원 아래로 내려가면` : t.dropOnly ? '값이 내려가면' : '값이 바뀌면') : t.watch === 'stock' ? '재고가 들어오면' : t.watch === 'items' ? '새 글이 올라오면' : '글이 바뀌면';
      return `${hostOf(t.url)} · ${what}`;
    }
  }
}
