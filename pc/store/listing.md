# 크롬 웹 스토어 등록 정보

| 항목 | 값 |
|---|---|
| 올리는 파일 | `python3 pc/store/pack.py pickle-extension.zip` 의 결과 |
| 이름 | 피클 클론 |
| 공개 범위 | 링크가 있는 사람만(일부 공개) |
| 카테고리 | 생산성 › 워크플로 및 계획 |
| 언어 | 한국어 |
| 아이콘 | `pc/extension/icons/128.png` |
| 화면 그림 | `pc/store/screenshot-1280x800.png` |
| 작은 홍보 그림 | `pc/store/promo-440x280.png` |
| 개인정보처리방침 | `https://github.com/farrar142/pickle-clone/blob/main/docs/pc-extension-privacy.md` |

## 짧은 설명

내 PC 의 피클 프로그램과 이어져, 시킨 일을 크롬에서 합니다.

## 자세한 설명

내가 띄운 피클 서버의 AI 에게 폰에서 일을 시키면, 이 확장이 내 PC 크롬에서 그 일을 합니다. 페이지를 열고 읽고 누르고 글을 넣습니다.

혼자서는 동작하지 않습니다. 윈도우용 피클 PC 프로그램과 피클 서버, 안드로이드 앱이 필요합니다(https://github.com/farrar142/pickle-clone).

- 피클이 연 탭에서 일합니다. 그 탭에서는 내 크롬의 로그인이 그대로 쓰입니다.
- 「내 탭 다루기」를 켜면 쓰던 탭도 일하는 동안 다룹니다. 팝업에서 끌 수 있습니다.
- 일하는 동안 크롬이 「이 브라우저 디버깅을 시작했습니다」 띠를 보입니다. 띠의 「취소」나 팝업의 「지금 멈추기」로 언제든 멈춥니다.
- 비밀번호 관리자 같은 다른 확장이 페이지에 화면을 끼워 넣어 크롬이 조작을 막으면, 피클이 연 그 탭에서만 그 화면을 떼어 냅니다. 내 탭에서는 떼지 않습니다.
- 화면 내용은 내 PC 프로그램을 거쳐 내 피클 서버로, 거기서 AI 모델 제공자로 갑니다.

## 단일 목적

사용자가 자신의 피클 AI 에게 시킨 브라우저 작업을 사용자의 크롬에서 수행한다.

## 권한이 필요한 까닭

| 권한 | 까닭 |
|---|---|
| `debugger` | 시킨 일의 탭을 읽고 누르고 입력하고 화면을 찍는다(DevTools 프로토콜). 다른 확장 API 로는 신뢰된 입력과 다른 출처 프레임 읽기가 안 된다 |
| `tabs` | 일할 탭을 열고 닫고, 「내 탭 다루기」에서 탭의 주소·제목 목록을 보인다 |
| `tabGroups` | 피클이 연 탭을 「피클」 묶음으로 보여 사용자의 탭과 구분한다 |
| `webNavigation` | 피클 탭의 링크가 연 새 탭·팝업을 따라가고, 프레임의 출처를 알아 집 안 주소 열기를 막는다 |
| `nativeMessaging` | 같은 PC 의 피클 PC 프로그램(`com.pickle.pc`)과 통신한다 |
| `declarativeNetRequestWithHostAccess` | 피클 탭의 페이지가 새 창으로 `localhost`·공유기 같은 집 안 주소를 여는 첫 요청을 막아 두고 판정한다 |
| `scripting` | 다른 확장의 프레임 때문에 조작이 막힌 피클 탭에서 그 프레임을 뗀다(확장에 든 `strip.js`) |
| `storage` | 피클이 연 탭 번호, 「내 탭 다루기」 설정, 임의의 프로필 번호 |
| `alarms` | PC 프로그램이 꺼져 있다 켜지면 다시 연결한다 |
| 모든 `http`·`https` 사이트 | 사용자가 어느 사이트의 일을 시킬지 미리 알 수 없다 |

## 원격 코드

**사용하지 않음.** 실행하는 JavaScript 파일은 모두 꾸러미에 있다. 입력란에 덧붙일 말:

> The extension loads no remote JavaScript or Wasm and uses no eval. The companion program installed by the user on the same PC sends Chrome DevTools Protocol commands (which may include Runtime.evaluate) that the extension forwards through the chrome.debugger API.

## 데이터 사용 신고

| 항목 | 답 |
|---|---|
| 웹사이트 콘텐츠 | 예 |
| 웹 기록(주소·제목) | 예 |
| 개인 식별 정보·건강·금융·인증 정보·개인 통신·위치·사용자 활동 | 아니오. 따로 모으지 않는다. 다만 다루는 페이지에 들어 있으면 웹사이트 콘텐츠로 함께 간다 |
| 제3자에게 판매·전송하지 않음(승인된 용도 제외) | 확인 |
| 단일 목적과 무관한 용도로 쓰지 않음 | 확인 |
| 신용 평가·대출에 쓰지 않음 | 확인 |

## 거절될 수 있는 것

| 위험 | 까닭 | 대응 |
|---|---|---|
| `debugger` + 모든 사이트 | 가장 넓은 권한이라 [심사가 길어진다](https://developer.chrome.com/docs/webstore/review-process) | 위 까닭 표. 빼면 확장이 동작하지 않는다 |
| 원격 조작 | 서버의 AI 가 브라우저를 다룬다 | 자세한 설명에 밝힌다. [Debugger API 는 원격 코드 금지의 예외](https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements) |
| 다른 확장 방해 | `strip.js` 가 다른 확장의 프레임을 뗀다 | 조작이 막힌 피클 탭에서만 떼고 설명에 밝힌다 |
| 혼자서는 시험할 수 없음 | 심사자에게 서버·PC 프로그램이 없다 | 심사 메모에 필요한 구성과 저장소 주소를 적는다. 시험 계정을 요구받을 수 있다 |
| 개인정보 표시의 타당성 | 사용자가 서버를 직접 띄운다 | 처리방침에 흐름을 적었다 |

## 공개되는 개발자 정보

| 것 | 공개 | 근거 |
|---|---|---|
| 게시자 이름 | 보인다(「제공:」) | [계정 설정](https://developer.chrome.com/docs/webstore/set-up-account) |
| 확인한 연락 이메일 | 확장의 연락처 정보에 보인다 | 같은 문서 |
| 실제 주소 | 유료 기능이 있는 항목에서 요구된다. 이 확장은 무료다 | 같은 문서 |
| 거래자(trader)로 신고한 경우 | 확인된 법적 이름·연락처가 사용자에게 제공된다 | [거래자 신고](https://developer.chrome.com/docs/webstore/program-policies/trader-disclosure) |
| 비거래자로 신고한 경우 | 소비자 권리 법이 적용되지 않는다는 안내가 붙는다. 그 밖에 무엇이 보이는지는 공식 문서에 없다(미확인) | 같은 문서 |

거래자인지는 게시자가 스스로 신고한다.

## 올린 뒤에 할 일

스토어가 정한 확장 ID 를 PC 프로그램의 스토어 주소 값에 넣는다. native host 는 폴더로 깐 확장의 ID 와 스토어 ID 를 함께 받는다.
