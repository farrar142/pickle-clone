/** 둘러보기 묶음(명세 06 §4). 묶음 제목은 앱이 정한다: 「오늘 많이 맡긴 일」·「이런 일을 맡겨 보세요」·「{피클 이름}의 제안」. */
export type ExploreGroup = 'popular' | 'starter' | 'suggestion';

/** 둘러보기의 분류 탭(명세 21 §16.19). 「추천」 탭은 분류가 아니라 묶음으로 채운다. */
export const EXPLORE_CATEGORIES = ['shopping', 'travel', 'family', 'schedule'] as const;
export type ExploreCategory = (typeof EXPLORE_CATEGORIES)[number];

/** `/v1/explore` 의 카드 하나(명세 06 §11). `message` 가 「시작하기」로 보내는 글 전체다. */
export interface WireExploreCard {
  id: string;
  group: ExploreGroup;
  title: string;
  body: string;
  message: string;
  /** 분류 탭에도 보이는 카드면 그 분류. */
  category?: ExploreCategory;
  liked?: boolean;
}

/** `GET /v1/explore` · `POST /v1/explore/refresh`. 연결 기능이 꺼져 있으면 빈 목록이다. */
export interface ExploreResponse {
  /** 「많이 맡긴 일」(또는 정해 둔 카드) 다음에 「제안」. */
  cards: WireExploreCard[];
  /** 분류 탭의 정해 둔 카드. 옛 앱의 목록에 섞이지 않게 따로 준다. */
  categoryCards: WireExploreCard[];
  /** 「제안」을 만드는 중이다. 잠시 뒤 다시 받는다. */
  pending: boolean;
  /** 오늘 남은 새로 고침 횟수. */
  refreshesLeft: number;
}

/** `POST /v1/explore/{id}/start` 의 답. 본문은 `{ clientId: UUID }` — 같은 값이면 말이 한 번만 들어간다. */
export interface ExploreStartResponse {
  messageId: string;
}

/** 「제안」을 만들어 달라는 사용자 id 의 Redis 집합. api 가 넣고 worker 가 뺀다. */
export const EXPLORE_WANT_KEY = 'pickle:explore:want';
/** 만드는 중 표시. */
export const explorePendingKey = (userId: string): string => `pickle:explore:pending:${userId}`;
/** 그날의 첫 요청을 한 번만 넣는 표시. */
export const exploreDailyKey = (userId: string, day: string): string => `pickle:explore:daily:${userId}:${day}`;

/** `YYYY-MM-DD`(사용자 시간대). 모르는 시간대면 `Asia/Seoul`. */
export function localDay(ms: number, timeZone: string): string {
  const format = (tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);
  try {
    return format(timeZone);
  } catch {
    return format('Asia/Seoul');
  }
}

/**
 * `quote` 검사에서 사용자의 말로 치는 글. 둘러보기 「제안」을 눌러 보낸 말(`body.fromExplore`)은 모델이 지은 글이라 빈 글이다(명세 06 §4).
 * 통화에서 받아 적은 말(`body.voice`, 명세 07 §7)도 틀릴 수 있어 빈 글이다.
 * 제안의 단추가 남긴 말(`body.fromSuggestion`, 명세 22 §4)도 서버의 글이라 빈 글이다.
 * 연습 전화의 결과 말풍선(`body.fromCall`, 명세 07 §8)은 상대의 말에서 나온 것이라 빈 글이다.
 * 새 `quote` 검사가 사용자 말풍선을 DB 에서 읽으면 이것을 거친다.
 */
export function quotableText(body: unknown): string {
  const b = body as { text?: unknown; fromExplore?: unknown; fromCall?: unknown; fromSuggestion?: unknown; unanswered?: unknown } | null | undefined;
  // 한도 때문에 답하지 않은 말은 근거가 아니다(명세 21 §3).
  return b && !b.unanswered && !b.fromExplore && !b.fromCall && !b.fromSuggestion && !isSpoken(b) && typeof b.text === 'string' ? b.text : '';
}

export const TRANSCRIPT_MARK = '[통화에서 받아 적은 말]';

/** 통화에서 생긴 말풍선(`body.voice`). */
export const isSpoken = (body: unknown): boolean => !!(body as { voice?: unknown } | null | undefined)?.voice;

/** `quote` 검사가 아닌 곳(모델 이력·작업 제목·부탁한 말)에 싣는 사용자 말. 통화의 말에는 표시를 붙인다. */
export function saidText(body: unknown): string {
  const b = body as { text?: unknown } | null | undefined;
  const text = typeof b?.text === 'string' ? b.text : '';
  return text && isSpoken(b) ? `${TRANSCRIPT_MARK} ${text}` : text;
}
