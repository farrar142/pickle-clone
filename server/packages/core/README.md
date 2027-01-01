# core

`apps/worker` 와 `apps/voice` 가 함께 쓰는 코드. `@pickle/core/<폴더>/<파일>.js` 로 가져온다.

| 폴더 | 담는 것 |
| --- | --- |
| `chat` | 대화 차례 |
| `phone` | 전화 |
| `peer` | 다른 피클과의 대화 |
| `automation` | 자동화 |
| `schedule` | 예약 |
| `connect` | 메일·캘린더 연결 |
| `purchase` | 구매·보관함 입력 |
| `partners` | 파트너 서비스 어댑터와 주문 |
| `travel` | 날씨·길 찾기·지도 어댑터와 도구 |
| `location` | 켠 사람의 현재 위치 |
| `profile` | 계정 프로필 소개 |
| `task` | 작업 상태·허락·중단 |
| `base` | 설정·기록·공용 도움 함수 |
| `notify` | 푸시·알림 글 |

## import 방향

화살표 방향(아래쪽)으로만 가져온다. `scripts/ci/imports.mjs` 가 `pnpm lint` 에서 검사한다.

```mermaid
flowchart TD
  chat --> phone --> peer --> automation
  automation --> schedule --> connect --> purchase --> task --> base --> notify
  task --> media --> base
  task --> mcp --> base
  task --> profile --> base
  task --> partners --> base
  task --> travel --> media
  travel --> location --> base
  travel --> base
```
