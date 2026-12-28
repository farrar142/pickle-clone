/**
 * 「모델을 끈 브리핑」을 당기기 전에 `PATCH /v1/schedules/{id}` 로 보내는 값.
 * 브리핑은 정한 시각 30~60분 앞에 준비를 시작하고, 시작한 실행이 남아 있으면 당긴 실행은 건너뛴다.
 * 시각을 12시간 뒤(한국 시각)로 옮기면 그 실행이 취소돼, 언제 돌려도 당긴 실행이 바로 보낸다.
 */
export function briefingHold(now) {
  const time = new Date(new Date(now).getTime() + (9 + 12) * 3_600_000).toISOString().slice(11, 16);
  return { rule: { every: 'daily', time }, instruction: '[오류]' };
}
