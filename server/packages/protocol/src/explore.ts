/** `/v1/explore` 의 카드 하나(명세 06 §11). */
export interface WireExploreCard {
  id: string;
  group: string;
  title: string;
  body: string;
  message: string;
}
