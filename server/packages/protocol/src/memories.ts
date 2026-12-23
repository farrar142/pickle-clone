/** `GET /v1/memories` 의 한 줄(명세 06 §11). */
export interface WireMemory {
  id: string;
  kind: string;
  text: string;
  source: string;
  observedAt: string;
  confirmed: boolean;
}
