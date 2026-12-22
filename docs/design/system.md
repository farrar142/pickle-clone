# 디자인 시스템 v1

| 항목 | 값 |
|---|---|
| 앱 이름 | 피클 클론 |
| 구조 | 피클과 같음: 화면 흐름, 정보 배치, 하단 탭 5칸, 작업 카드·파일 카드 구성, 상호작용 (`captures/phone/feature-map.md`) |
| 겉모습 | 자체: 색, 로고, 앱 아이콘, 그림, 글꼴, 말투 |
| 코드 | `android/designsystem` 모듈의 `PickleTheme` |
| 미리보기 | debug 빌드 `DesignPreviewActivity`, 스크린샷 `docs/design/screenshots/design-{light,dark}.png` |

## 색

브라인(절임물) 초록 + 머스터드. 피클의 파랑·검정 배합과 겹치지 않게 초록을 주색으로 둔다. 기기 배경화면 색(dynamic color)은 따르지 않는다.

### 역할 색

| 역할 | 라이트 | 다크 | 쓰는 곳 |
|---|---|---|---|
| primary | `#1E6B45` | `#8FD5A9` | 보내기 버튼, 진행 중 단계, 링크, 상태 줄 |
| onPrimary | `#FFFFFF` | `#00391F` | primary 위 글자·아이콘 |
| primaryContainer | `#C8EBD5` | `#005231` | 선택된 탭 표지, 파일 표지, 아바타 |
| onPrimaryContainer | `#002112` | `#ABF2C4` | 위 바탕의 글자·아이콘 |
| secondary | `#7A5300` | `#F9BC4E` | 강조 하나(혜택·이벤트), 로고 반짝임 |
| secondaryContainer | `#FFDDA6` | `#644000` | 칩 선택, 배지 |
| tertiary | `#3D6373` | `#A5CCDF` | 보조 정보(연락처 그룹 등) |
| background / surface | `#FBF9F4` | `#121411` | 화면 바탕 |
| onSurface | `#1B1C19` | `#E3E3DD` | 본문 글자 |
| onSurfaceVariant | `#575C54` | `#C3C8BD` | 보조 글자, 꺼진 아이콘 |
| surfaceContainer | `#EFEDE8` | `#1E201D` | 피클 말풍선, 작업 카드, 파일 카드 |
| surfaceContainerHigh | `#E9E8E2` | `#282B27` | 입력 막대 |
| outline | `#767A72` | `#8D9288` | 입력 테두리 |
| outlineVariant | `#C6C8BF` | `#434840` | 구분선 |
| error | `#BA1A1A` | `#FFB4AB` | 실패, 되돌릴 수 없는 동작 |
| errorContainer | `#FFDAD6` | `#93000A` | 오류 띠 |

### 의미 색 (`PickleTheme.colors`)

| 이름 | 라이트 | 다크 | 쓰는 곳 |
|---|---|---|---|
| success | `#1E7A3E` | `#7EDB97` | 작업 완료 |
| successContainer | `#C9F0D2` | `#0F5227` | 완료 띠 |
| warning | `#8A5100` | `#FFB869` | 한도 가까움, 허락 필요 |
| warningContainer | `#FFDCBE` | `#6A3C00` | 경고 띠 |
| info | `#36618E` | `#A0CAFD` | 안내 |
| infoContainer | `#D1E4FF` | `#194975` | 안내 띠 |
| bubbleMine / onBubbleMine | `#1E6B45` / `#FFFFFF` | `#005231` / `#ABF2C4` | 내가 보낸 말풍선 |
| bubbleAgent / onBubbleAgent | `#EFEDE8` / `#1B1C19` | `#1E201D` / `#E3E3DD` | 피클 말풍선·카드 |

### 대비 (WCAG, 본문 4.5 이상)

| 짝 | 라이트 | 다크 |
|---|---|---|
| onSurface / surface | 16.3 | 14.4 |
| primary 글자 / surface | 6.2 | 10.8 |
| onPrimary / primary | 6.5 | 7.6 |
| onSurfaceVariant / 카드 | 5.9 | 9.6 |
| success·warning·error·info / surface | 5.1–6.1 | 10.9–11.0 |

### 작업 단계 색·아이콘 (`TaskStage`)

| 단계(status) | 아이콘 | 색 |
|---|---|---|
| queued, provisioning | `schedule` | onSurfaceVariant |
| running | `progress_activity` | primary |
| succeeded | `check_circle` | success |
| failed | `error` | error |

## 글꼴

기기 기본 산세리프(한글은 기기 한글 글꼴). 글꼴 파일은 넣지 않는다. 한글 자간 0.

| 단계 | 크기/줄높이 (sp) | 굵기 | 쓰는 곳 |
|---|---|---|---|
| displaySmall | 32/40 | Bold | 온보딩 큰 제목 |
| headlineMedium | 28/36 | Bold | 화면 제목(나의 피클 등) |
| headlineSmall | 24/32 | Bold | 시트 제목 |
| titleLarge | 20/28 | SemiBold | 섹션 제목, 이모지 아이콘 |
| titleMedium | 17/24 | SemiBold | 피클 이름, 작업 카드 제목 |
| titleSmall | 15/20 | SemiBold | 파일 이름, 목록 제목 |
| bodyLarge | 17/26 | Regular | 말풍선 본문, 입력 |
| bodyMedium | 15/22 | Regular | 카드 본문, 현재 단계 |
| bodySmall | 13/18 | Regular | 캡션, 경과 시간, 파일 정보 |
| labelLarge | 15/20 | Medium | 버튼 |
| labelMedium | 13/16 | Medium | 상태 줄, 칩 |
| labelSmall | 11/14 | Medium | 탭 이름 |

## 간격 (`PickleTheme.spacing`, 4dp 격자)

| 토큰 | dp | 쓰는 곳 |
|---|---|---|
| none | 0 | |
| xxs | 2 | 아이콘·글자 미세 조정 |
| xs | 4 | 카드 안 줄 사이(`cardGap`), 아이콘-글자 |
| sm | 8 | 말풍선 사이, 막대 위아래 |
| md | 12 | 말풍선 안 위아래, 표지-글자 |
| lg | 16 | 화면 좌우(`screenHorizontal`), 카드 안(`cardPadding`) |
| xl | 20 | 섹션 사이 |
| xxl | 24 | 시트 안 |
| xxxl | 32 | 빈 상태 위아래 |

## 크기 (`PickleTheme.sizes`)

| 토큰 | dp |
|---|---|
| iconSm / iconMd / icon / iconLg | 16 / 20 / 24 / 32 |
| touchTarget | 48 |
| avatarSm / avatar / avatarLg | 32 / 40 / 72 |
| tabBarHeight | 64 |
| tabLabelMaxFontScale | 1.3 (배율. 탭 이름은 글씨 크기 설정을 여기까지만 따른다) |
| inputBarHeight | 52 |
| fileBadge | 40 |
| divider / progressStroke | 1 / 2 |
| bubbleMaxWidth | 320 |

## 모양

| 토큰 | 모서리 | 쓰는 곳 |
|---|---|---|
| shapes.extraSmall | 4 | 꼬리표 |
| shapes.small | 8 | 색 견본, 작은 칩 |
| shapes.medium | 12 | 파일 표지, 입력 상자 |
| shapes.large | 16 | 대화 상자 |
| shapes.extraLarge | 24 | 큰 카드 |
| PickleTheme.shapes.card | 16 | 작업 카드, 파일 카드 |
| PickleTheme.shapes.bubbleMine | 20, 오른쪽 위 6 | 내 말풍선 |
| PickleTheme.shapes.bubbleAgent | 20, 왼쪽 위 6 | 피클 말풍선 |
| PickleTheme.shapes.sheet | 위 24 | 바텀 시트(문서 보기) |
| PickleTheme.shapes.pill | 원 | 입력 막대, 보내기 버튼, 아바타 |

## 그림자 (`PickleTheme.elevation`)

| 토큰 | dp | 쓰는 곳 |
|---|---|---|
| flat | 0 | 기본. 카드·말풍선·탭 막대는 면 색으로만 나눈다 |
| raised | 1 | 눌리는 목록 행 |
| floating | 3 | 떠 있는 버튼 |
| overlay | 6 | 시트, 메뉴 |

## 아이콘

| 규칙 | 값 |
|---|---|
| 출처 | Material Symbols Rounded (Apache 2.0), weight 400, grade 0, 24px |
| 모양 | 기본은 선. 선택된 탭만 채움(`fill1`) |
| 색 | 글자 색을 따른다(`tint`). 단계 아이콘만 단계 색 |
| 크기 | 막대·버튼 24, 카드 안 20, 글자 옆 16 |
| 이모지 | 서버 번들 `Icon` 노드·작업 제목에서만 |

| 이름 | 파일 | Symbols |
|---|---|---|
| 탭: 채팅 / 둘러보기 / 연락처 / 보관함 / 내 피클 | `ic_tab_*` (+ `_filled`) | chat_bubble / explore / group / inventory_2 / person |
| 보내기 | `ic_send` | arrow_upward |
| 첨부 / 받아쓰기 / 통화 | `ic_add` / `ic_mic` / `ic_call` | add / mic / call |
| 메뉴 / 닫기 / 열기 | `ic_menu` / `ic_close` / `ic_chevron_right` | menu / close / chevron_right |
| 공유 / 저장 | `ic_share` / `ic_download` | share / download |
| 작업 단계 | `ic_task_queued·running·succeeded·failed` | schedule / progress_activity / check_circle / error |
| 단계 종류: 검색 / 웹 / 쓰기 | `ic_search` / `ic_language` / `ic_edit_note` | search / language / edit_note |
| 파일 / 그림 파일 | `ic_file` / `ic_file_image` | description / image |

## 앱 아이콘·로고

| 항목 | 값 |
|---|---|
| 형식 | 적응형 아이콘(벡터), `mipmap-anydpi/ic_launcher.xml`, 테마 아이콘용 monochrome 포함 |
| 바탕 | `#1E6B45` |
| 그림 | 40° 기운 오이 피클(`#8FD5A9`, 돌기 `#4E9A6D`) + 오른쪽 위 머스터드 반짝임(`#F9BC4E`) |
| 피클 캐릭터 | 없음. 아바타는 이름 첫 글자를 primaryContainer 원에 |

## 말투

| 규칙 | 예 |
|---|---|
| 해요체 존댓말 | 「정리해 둘게요」, 「준비하는 중」 |
| 짧게, 한 줄에 한 가지 | 「완료 · 방금」 |
| 버튼은 동사로 | 「보내기」, 「저장」, 「공유」 |
| 상태 줄은 「~하는 중」 | 「생각하는 중」, 「웹 둘러보는 중」, 「쓰는 중」 |
| 오류는 무엇이 안 됐는지 + 할 일 | 「연결이 끊겼어요. 다시 시도해 주세요」 |
| 느낌표·이모지 남발 안 함 | 축하·완료에만 하나 |
| 기계 용어 감추기 | 「샌드박스」 대신 「작업 공간」 |

## 화면별 적용

| 화면 | 적용 |
|---|---|
| 상단 | 메뉴 아이콘, 아바타(avatar 40) + 이름(titleMedium) + 상태 줄(labelMedium, primary), 오른쪽 「초대」(labelLarge, primary) |
| 채팅 | 내 말풍선 bubbleMine 오른쪽, 피클 말풍선 bubbleAgent 왼쪽, 최대 폭 320, 사이 sm |
| 작업 카드 | 서버 번들 `Card`: surfaceContainer, 모서리 16, 안 16, 줄 사이 4. 제목 titleMedium, 단계 bodyMedium, 경과·안내 bodySmall onSurfaceVariant |
| 파일 카드 | 서버 번들 `FileCard`: 같은 바탕, 표지 40(primaryContainer + 문서 아이콘), 이름 titleSmall 한 줄 말줄임, 정보 bodySmall, 누를 수 있으면 오른쪽 chevron |
| 입력 막대 | pill, surfaceContainerHigh, 높이 52. 첨부·받아쓰기 아이콘 onSurfaceVariant, 보내기는 primary 원 |
| 하단 탭 | surface 바탕, 그림자 없음. 선택: primaryContainer 표지 + 채운 아이콘, 나머지 선 아이콘 onSurfaceVariant. 이름 labelSmall |
| 둘러보기 | 칩 labelMedium(선택 secondaryContainer), 추천 카드 card 모양, 「시작」 버튼 primary |
| 연락처 | 행 높이 touchTarget 이상, 아바타 40, 그룹 이름 tertiary |
| 보관함 | 파일 카드와 같은 표지·글꼴, 목록 사이 sm |
| 나의 피클 | 행 목록, 사용량 막대 primary(80% 넘으면 warning) |
| 로그인·온보딩 | 큰 제목 displaySmall, 버튼 pill, 바탕 background |
| 문서 보기 시트 | sheet 모양, overlay 그림자, 닫기·저장·공유 아이콘 |

## 지키는 장치

| 장치 | 내용 |
|---|---|
| `TokenOnlyTest` (`android/designsystem`) | designsystem 밖 `src/main`·`src/debug` 의 Kotlin 에서 `Color(0x…)`, `Color.Red` 류, `16.dp`·`14.sp` 같은 숫자 크기(`0.dp` 제외), `FontWeight`·`FontFamily`·`fontSize`·`TextStyle(`, `RoundedCornerShape(`, `MaterialTheme {`, 색 배합 생성을 찾으면 실패 |
| 예외 | 서버 번들이 주는 `spacing`·`size` 값(`(x).dp`)은 데이터라 통과 |
| 스크린샷 | `./gradlew :app:testDebugUnitTest --tests '*DesignPreviewScreenshotTest*' -Ppickle.screenshotDir=../docs/design/screenshots` (평소 시험에서는 빠짐) |
