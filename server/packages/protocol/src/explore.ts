/** `/v1/explore` 의 카드 하나(명세 06 §11). */
export interface WireExploreCard {
  id: string;
  group: string;
  title: string;
  body: string;
  message: string;
}

/**
 * `quote` 검사에서 사용자의 말로 치는 글. 둘러보기 「제안」을 눌러 보낸 말(`body.fromExplore`)은 모델이 지은 글이라 빈 글이다(명세 06 §4).
 * 새 `quote` 검사가 사용자 말풍선을 DB 에서 읽으면 이것을 거친다.
 */
export function quotableText(body: unknown): string {
  const b = body as { text?: unknown; fromExplore?: unknown } | null | undefined;
  return b && !b.fromExplore && typeof b.text === 'string' ? b.text : '';
}
