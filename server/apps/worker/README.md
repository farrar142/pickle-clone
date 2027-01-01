# worker

음성 컨테이너(`apps/voice`)와 함께 쓰는 코드는 `packages/core` 에 같은 폴더 이름으로 있고, 방향도 아래 그림을 같이 따른다.

| 폴더 | 담는 것 |
| --- | --- |
| `src` 바로 아래(root) | 시작 파일 |
| `account` | 계정 삭제 |
| `watch` | 웹 지켜보기 |
| `run` | 작업 실행(루프·그래프·자리·복구) |
| `chat` | 대화 차례 |
| `phone` | 전화 |
| `peer` | 다른 피클과의 대화 |
| `automation` | 자동화 |
| `proactive` | 먼저 말하기 |
| `schedule` | 예약 |
| `connect` | 메일·캘린더 연결 |
| `pc` | 내 PC |
| `computer` | 서버 컴퓨터·로그인 상태 |
| `purchase` | 구매·보관함 입력 |
| `task` | 작업 상태·허락·중단·직접 하기 |
| `base` | 설정·기록·공용 도움 함수 |
| `notify` | 푸시·알림 글 |

## import 방향

화살표 방향(아래쪽)으로만 가져온다. `scripts/ci/imports.mjs` 가 이 그림을 읽어 `pnpm lint` 에서 검사한다.

```mermaid
flowchart TD
  root --> account --> watch --> run --> chat --> phone --> peer --> automation
  automation --> proactive --> connect
  automation --> schedule --> connect --> pc --> computer --> purchase --> task --> base --> notify
  task --> media --> base
  task --> mcp --> base
  task --> profile --> base
  task --> partners --> base
  task --> travel --> media
  travel --> base
```
