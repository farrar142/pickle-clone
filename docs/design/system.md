# 디자인 시스템 v2

| 항목 | 값 |
|---|---|
| 앱 이름 | 피클 클론 |
| 구조 | 피클과 같음: 화면 흐름, 정보 배치, 하단 탭 5칸, 작업 카드·파일 카드 구성, 상호작용 (`captures/phone/feature-map.md`) |
| 겉모습 | 자체: 색, 로고, 앱 아이콘, 그림, 글꼴, 말투 |
| 코드 | `android/designsystem` 모듈의 `PickleTheme` 과 공통 부품 |
| 미리보기 | debug 빌드 `DesignPreviewActivity`, 스크린샷 `docs/design/screenshots/design-{light,dark}.png` |

## 색

브라인(절임물) 초록이 주색이다. 기기 배경화면 색(dynamic color)은 따르지 않는다.

| 규칙 | 내용 |
|---|---|
| 겨자색 | 사용자가 답해야 할 때만. 순서·반영 대기와 닫힘은 회색 |
| 답만 한 상태 | 「주문하기로 답했어요」 같은 상태에는 완료 체크·완료 색을 쓰지 않는다 |
| 빨강 | 실패, 데이터나 상대에게 닿는 동작 |

### 역할 색

| 역할 | 라이트 | 다크 | 쓰는 곳 |
|---|---|---|---|
| primary | `#1E6B45` | `#8FD5A9` | 주 버튼, 링크, 상태 줄, 고른 탭 막대 |
| onPrimary | `#FFFFFF` | `#00391F` | primary 위 글자·아이콘 |
| primaryContainer | `#C8EBD5` | `#005231` | 파일 표지, 이름 아바타 |
| secondaryContainer | `#FFDDA6` | `#4C3600` | 칩 선택, 배지 |
| background / surface | `#FBF9F4` | `#121411` | 화면 바탕 |
| onSurface | `#1B1C19` | `#E3E3DD` | 본문 글자 |
| onSurfaceVariant | `#51564E` | `#C3C8BD` | 보조 글자, 꺼진 아이콘 |
| surfaceContainer | `#F1EFE8` | `#1F221E` | 카드, 입력 막대 |
| outlineVariant | `#DEDDD3` | `#3A3F37` | 구분선 |
| errorContainer / onErrorContainer | `#FFE9E6` / `#8C0F0F` | `#4A1512` / `#FFDAD6` | 오류 상자, 실패 머리띠 |

### 의미 색 (`PickleTheme.colors`)

| 이름 | 라이트 | 다크 | 쓰는 곳 |
|---|---|---|---|
| success | `#1E7A3E` | `#7EDB97` | 작업 완료 |
| warning | `#8A5100` | `#FFB869` | 한도 가까움 |
| info | `#36618E` | `#A0CAFD` | 안내 |
| bubbleMine / onBubbleMine | `#1E6B45` / `#FFFFFF` | `#005231` / `#C9F8DA` | 내 말풍선 |
| bubbleAgent / onBubbleAgent | `#F1EFE8` / `#1B1C19` | `#1F221E` / `#E3E3DD` | 피클 말풍선 |
| surfaceRaised | `#FFFFFF` | `#2A2D28` | 카드·확인 창·입력 칸 바탕 |
| textOff | `#62675F` | `#A2A89D` | 못 누르는 것의 글자 |
| tonal / onTonal | `#E3F2E8` / `#0B4A2C` | `#1C3A2A` / `#B5EFCB` | 진행 중·켜짐의 옅은 면 |
| askLine / askBand / onAskBand | `#D99A1C` / `#FFDDA6` / `#3F2900` | `#E0A83E` / `#4C3600` / `#FFDDA6` | 답해야 하는 것 |
| dangerFill / onDangerFill | `#BA1A1A` / `#FFFFFF` | `#C62F2A` / `#FFFFFF` | 끊기·종료 면 |
| disc | `#1E6B45` | `#1E6B45` | 피클 그림의 원 |

### 말풍선 색 (`BubbleColor`, bubbleMine / onBubbleMine)

| 이름 | 라이트 | 다크 |
|---|---|---|
| 기본 | 의미 색의 bubbleMine | 의미 색의 bubbleMine |
| 검정 | `#1B1C19` / `#FFFFFF` | `#3A3D37` / `#FFFFFF` |
| 크림 | `#FBEBC0` / `#3A2E0A` | `#4A4022` / `#F6E7B8` |
| 연보라 | `#E6DDF7` / `#2A1F4A` | `#43385E` / `#EADFFF` |
| 청록 | `#00696D` / `#FFFFFF` | `#004F52` / `#B8F1F2` |
| 분홍 | `#FADAE3` / `#4A1426` | `#5E2C3D` / `#FFD9E2` |

### 작업 단계 색·아이콘 (`TaskStage`)

| 단계(status) | 아이콘 | 색 |
|---|---|---|
| queued, provisioning | `schedule` | onSurfaceVariant |
| running | `progress_activity` | primary |
| succeeded | `check_circle` | success |
| failed | `error` | error |

## 글꼴

Pretendard Variable 1.3.9 (`res/font/pretendard_variable.ttf`, 라이선스 `assets/licenses/Pretendard-OFL.txt`, OFL 1.1). 한글 자간 0.

| 단계 | 크기/줄높이 (sp) | 굵기 | 쓰는 곳 |
|---|---|---|---|
| displaySmall, headlineMedium | 28/36 | 800 | 온보딩·탭 화면 제목 |
| headlineSmall, titleLarge | 22/30 | 700 | 시트·확인 창·머리 제목 |
| titleMedium | 17/24 | 600 | 피클 이름, 카드 제목 |
| titleSmall | 15/20 | 600 | 목록 제목, 파일 이름 |
| bodyLarge | 17/26 | 400 | 말풍선, 입력 |
| bodyMedium | 15/22 | 400 | 카드 본문 |
| bodySmall | 13/18 | 400 | 캡션 |
| labelLarge | 15/20 | 600 | 버튼 |
| labelMedium | 13/16 | 600 | 상태 줄, 칩, 머리띠 |
| labelSmall | 11/14 | 500 | 탭 이름, 구역 제목 |
| `PickleTheme.type.amount` | 28/36 | 700 | 금액 |
| `PickleTheme.type.emphasis` | 20/28 | 700 | 카드의 강조 값 |
| `PickleTheme.type.tabSelected` | 11/14 | 700 | 고른 탭 이름 |

글씨 크기 설정(`TextSize`: 0.85·1·1.15배)은 글꼴 단계의 크기·줄 높이에 곱한다. 배율로 화면을 바꾸는 곳은 `effectiveFontScale()` 을 읽는다.

아이폰은 시스템 글자 크기를 `FollowSystemTextSize` 로 따라간다. 창·시트·메뉴·툴팁 안은 배율이 새로 들어오므로 내용을 `SystemTextSize` 로 감싼다(`PickleDialog`·`PickleSheet`·`PickleMenu` 는 감싸 둔다).

## 간격 (`PickleTheme.spacing`, 4dp 격자)

| 토큰 | dp |
|---|---|
| none / xxs / xs / sm / md | 0 / 2 / 4 / 8 / 12 |
| lg / xl / xxl / xxxl | 16 / 20 / 24 / 32 |
| screenHorizontal / cardPadding / cardGap | 16 / 16 / 4 |

## 크기 (`PickleTheme.sizes`)

| 토큰 | dp |
|---|---|
| iconSm / iconMd / icon / iconLg | 16 / 20 / 24 / 32 |
| touchTarget / button / row | 48 / 48 / 56 |
| header / tabHeader / tabBarHeight / inputBarHeight | 56 / 68 / 64 / 48 |
| composerDisc(입력칸 안 보내기의 보이는 원, 눌리는 자리는 48) | 36 |
| avatarSm / avatar / avatarLg / pickleLg | 32 / 40 / 72 / 144 |
| divider / rule | 1 / 2 |
| markBar × markWidth / quoteBar | 3 × 32 / 3 |
| buttonBorder / askBorder | 1.5 / 2 |
| progress / progressWidth / progressSmallWidth / progressStroke | 40 / 4 / 3 / 2 |
| fileBadge / qr / bubbleMaxWidth | 40 / 200 / 320 |
| stateButtonWidth | 128 |
| pickleIntro / pickleKey | 64 / 96 |
| tabLabelMaxFontScale | 1.3 배 |

## 모양·그림자

| `PickleTheme.shapes` | 모서리 |
|---|---|
| bubbleMine / bubbleAgent | 18, 꼬리 4 (오른쪽 위 / 왼쪽 위) |
| card / button, field / badge | 12 / 10 / 8 |
| dialog / sheet / pill | 16 / 위 24 / 원 |
| composer(채팅 입력칸) | 28. 한 줄(48)에서는 알약, 여러 줄로 높아져도 그대로. 한 줄에 「+ · 글 · 마이크 · 보내기」, 두 줄부터 글이 위·버튼이 아래, 여섯 줄 뒤로는 칸 안에서 스크롤 |

| `PickleTheme.elevation` | dp | 쓰는 곳 |
|---|---|---|
| flat | 0 | 기본 |
| raised | 1 | 답해야 하는 카드 |
| floating | 3 | 떠 있는 버튼 |
| overlay | 6 | 시트, 메뉴 |

## 공통 부품 (`app.pickleclone.designsystem`)

| 부품 | 쓰는 법 | 규칙 |
|---|---|---|
| 버튼 | `PickleButton(label, onClick, kind = ButtonKind.Primary, enabled, icon)` | `Primary`·`Outline`·`Text`·`TextDanger`·`Danger`·`OutlineDanger` |
| 결정 버튼 묶음 | `DecisionButtons(approve, onApprove, reject, onReject, extra, onExtra, approveEnabled)` | 폭·글씨 크기와 상관없이 늘 세로, 주 버튼이 위 |
| 추가 버튼 | `AddButton(label, onClick)` | 화면 좌우 여백 포함 |
| 통화 조작 묶음 | `CallControls(listOf(CallToggle(label, icon, on, onToggle, state)), end, endIcon, onEnd)` | 토글은 켜짐이면 진한 채움, 「끊기」는 따로 아래. 글씨를 크게 키우면 아이콘 없이 한 줄 |
| 확인 창 | `PickleConfirmDialog(title, confirm?, onConfirm, onDismiss, message, dismiss, danger, confirmEnabled) { … }` | 제목은 대상이 든 질문, 결과 한 줄. 왼쪽 닫기·오른쪽 동작(가로 배치는 여기만). 데이터나 상대에 닿으면 `danger = true` |
| 뒤로 머리 | `ScreenHeader(title, onBack, line) { actions }` | |
| 탭 화면 머리 | `TabHeader(title) { actions }` | |
| 피클 머리 | `PickleHeader(name, status, ask, onClick)` | `ask = true` 면 상태를 겨자 배지로 |
| 답 필요 배지 | `AskBadge(text)` | |
| 아래 탭 | `BottomTabs(listOf(BottomTab(label, icon)), selected, onSelect)` | 고른 칸 위 3dp 막대 |
| 위 탭 | `TopTabs(labels, selected, onSelect, marked, mark)` | `marked` 탭 아래 작은 글(지금 적용된 곳) |
| 구역 제목 | `SectionTitle(text)` | 2dp 선 |
| 목록 줄 | `ListRow(title, detail, onClick, enabled, leading, trailing, below)` | 상자 없음. 다음 화면으로 가면 `trailing = { Chevron() }` |
| 토글 줄 | `SwitchRow(title, checked, onCheckedChange, detail, enabled)` | 줄 전체가 누르는 자리 |
| 카드 | `StatusCard(CardState.Ask, band, bandAction) { … }` | 닫기는 머리띠의 `bandAction`. `Ask`(겨자)·`Running`·`Waiting`·`Done`·`Failed` |
| 결과 줄 | `ResultLine(ResultKind.Succeeded, text)` | `Succeeded`·`Answered`(채운 말풍선, 완료 표시·완료 색 아님)·`Declined`·`Failed`·`Waiting` |
| 원문 상자 | `CodeBlock(text, onSeenEnd)` | 명령·경로·파일 내용. 고정폭, 가로 스크롤 없음, 길면 상자 안 세로 스크롤. 줄바꿈·보이지 않는 글자·방향 글자는 표시(`revealText`). 허락 버튼은 `onSeenEnd` 뒤에 켠다 |
| 바깥 글 인용 | `QuoteBlock(source) { … }` | 세로줄 |
| 진행 표시 | `Progress(small = false)` | |
| 화면 전체 상태 | `ScreenState(ScreenStateKind.Done, title, detail, action, onAction)` | `Failed`·`Done`·`Waiting`. 아이콘 없이 가운데 글 + 외곽선 버튼 |
| 아래 고정 버튼 자리 | `BottomDock { … }` | 주 동작은 본문 스크롤 밖 여기에 |
| 불러오기 실패 | `LoadFailed(message, onRetry)` | |
| 빈 화면 | `EmptyView(title, hint, pickle)` | |
| 화면 단위 오류 | `ErrorBox(text)` | |
| 입력 칸 | `PickleField(value, onValueChange, label, error, help, enabled, singleLine, keyboardOptions, keyboardActions, showLabel, placeholder)` | 이름은 칸 위(위에 `SectionTitle` 이 있으면 `showLabel = false`). 칸 오류는 `error`: 빨간 테두리 + 아래 빨간 글. 빈 칸 안의 흐린 글은 `placeholder` |
| 피클 그림 | `PickleDisc(size)` | |
| 이름 아바타 | `InitialAvatar(name, photo)` | 사람이면 프로필 사진 크기(`PhotoSize`: 0·0.75·1·1.25·1.5배)를 따른다. 서비스 이름이면 `photo = false` |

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
| 탭: 채팅 / 둘러보기 / 연락처 / 보관함 / 나의 피클 | `ic_tab_*` (+ `_filled`) | chat_bubble / explore / group / inventory_2 / person |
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
| 그림 | 45° 기운 피클(꼭지·돌기·씨·윤기). 앱 안 그림은 `drawable/pickle.xml`, 알림 아이콘은 한 색 |
| 피클 아바타 | `PickleDisc`. 사람은 이름 첫 글자(`InitialAvatar`) |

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

## 지키는 장치

| 장치 | 내용 |
|---|---|
| `TokenOnlyTest` (`android/designsystem`) | designsystem 밖 `src/main`·`src/debug` 의 Kotlin 에서 `Color(0x…)`, `Color.Red` 류, `16.dp`·`14.sp` 같은 숫자 크기(`0.dp` 제외), `FontWeight`·`FontFamily`·`fontSize`·`TextStyle(`, `RoundedCornerShape(`, `MaterialTheme {`, 색 배합 생성을 찾으면 실패 |
| 예외 | 서버 번들이 주는 `spacing`·`size` 값(`(x).dp`)은 데이터라 통과 |
| `ContrastTest` (`android/designsystem`) | 라이트·다크의 글자/바탕 짝 대비 4.5 이상 |
| `ComponentTest` (`android/app`) | 폭 320dp·글씨 200% 에서 결정 버튼 배치, 누르는 자리 48dp 이상 |
| `ComponentScreenshotTest` (`android/app`) | 부품마다 라이트·다크 렌더. PNG 는 `-Ppickle.screenshotDir` 를 줄 때만 저장 |
| 미리보기 스크린샷 | `./gradlew :app:testProdDebugUnitTest --tests '*DesignPreviewScreenshotTest*' -Ppickle.screenshotDir=../docs/design/screenshots` |
