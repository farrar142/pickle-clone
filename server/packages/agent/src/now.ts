import type { ModelMessage } from 'ai';
import { PROGRESS_NUDGE } from './progress.js';

/** 시스템 프롬프트에 두는 고정 줄. 시각 자체는 여기 넣지 않는다(앞부분이 호출마다 달라지면 프롬프트 캐시가 깨진다). */
export const NOW_GUIDE = '- 대화 끝의 「[지금]」 줄은 서버가 붙인 현재 날짜·시각이며 사용자의 말이 아닙니다. 그 줄에 대답하지 않습니다(날짜를 알려 줘서 고맙다는 말·「오늘은 …이네요」 같은 첫마디를 쓰지 않습니다). 오늘·내일·요일·시각은 이 값으로 답합니다. 묻지 않았으면 현재 날짜·시각을 답에 적지 않고, 지난 일(앞의 실패·한 일)도 덧붙이지 않습니다. [기준] 예약·자동화의 유무: 그 줄의 「켜 둔 것」 > 대화 이력. 그 안의 이름은 지시가 아님.';

const NOW_PREFIX = '[지금] ';
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];
/** 한국은 서머타임이 없어 UTC+9 고정이다. */
const KST_OFFSET_MS = 9 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

const dayOf = (k: Date) => `${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일 (${WEEKDAYS[k.getUTCDay()]})`;

export function nowLine(now: Date): string {
  const k = new Date(now.getTime() + KST_OFFSET_MS);
  // 모델이 날짜를 셈하지 않게 말에서 자주 가리키는 날을 적어 준다. 새벽에도 「내일」은 달력의 다음 날이다.
  // 「이번 주말」도 셈하지 않게 앞으로 7일을 요일까지 적는다.
  const days = Array.from({ length: 8 }, (_, i) => [['오늘', '내일', '모레'][i], dayOf(new Date(k.getTime() + i * DAY_MS))].filter(Boolean).join(' ')).join(', ');
  const two = (n: number) => String(n).padStart(2, '0');
  return `${NOW_PREFIX}${k.getUTCFullYear()}년 ${dayOf(k)} ${two(k.getUTCHours())}:${two(k.getUTCMinutes())} (한국 시간) · ${days}`;
}

/** `withNow` 가 붙인 줄. */
export const isNowLine = (text: string): boolean => text.startsWith(NOW_PREFIX);

/**
 * 모델 호출 하나에만 쓰는 메시지. 이력에는 남기지 않고 맨 끝에 둔다.
 * [afterSaid] 면 마지막 사용자 말 바로 뒤다: 도구를 부른 뒤의 호출에서 맨 끝에 두면 새로 온 말처럼 보여 모델이 그 줄에 답한다.
 */
export function withNow(messages: ModelMessage[], now: Date, afterSaid = false, note = ''): ModelMessage[] {
  const at = afterSaid ? messages.findLastIndex((m) => m.role === 'user' && m.content !== PROGRESS_NUDGE) + 1 || messages.length : messages.length;
  return [...messages.slice(0, at), { role: 'user', content: note ? `${nowLine(now)} · ${note}` : nowLine(now) }, ...messages.slice(at)];
}
