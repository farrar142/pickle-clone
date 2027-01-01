// 「함께한 추억」(명세 21 §16.20): 대화의 앞부분을 피클이 적어 둔 일기.

export const DIARY_TITLE_MAX = 40;
export const DIARY_BODY_MAX = 1_000;
/** 일기를 쓸 거리가 있는지 볼 사용자의 Redis 집합. */
export const DIARY_WANT_KEY = 'pickle:diary:want';

export interface WireDiary {
  id: string;
  title: string;
  body: string;
  /** `YYYY-MM-DD`. 하루치면 [toDate] 와 같다. */
  fromDate: string;
  toDate: string;
}

/** `GET /v1/diaries`. 최근 날짜가 앞이다. */
export interface DiariesResponse {
  diaries: WireDiary[];
}

/** `PATCH /v1/diaries/{id}`. */
export interface DiaryPatchRequest {
  title: string;
  body: string;
}
