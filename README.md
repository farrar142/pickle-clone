# pickle-clone

폰에서 말로 부탁하면 AI 비서 「피클」이 대신 일하는 서비스를 따라 만든 학습용 프로젝트다. 안드로이드 앱(Kotlin), 서버(TypeScript), 윈도우 PC 프로그램과 크롬 확장이 한 저장소에 있다. 포크해서 고치고, 자기 도메인에 셀프호스팅할 수 있다.

<p>
  <img src="docs/design/screenshots/app-chat.png" width="240" alt="부탁한 일이 작업 카드로 진행되는 채팅 화면">
  <img src="docs/design/screenshots/app-permission.png" width="240" alt="주문 전에 뜨는 허락 카드">
  <img src="docs/design/screenshots/app-autonomy.png" width="240" alt="어디까지 알아서 할지 고르는 권한 설정 화면">
</p>

화면의 이름·가게·금액은 지어낸 것이다.

- [할 수 있는 일](#할-수-있는-일)
- [피클과 비교](#피클과-비교)
- [아키텍처](#아키텍처)
- [셀프호스팅](#셀프호스팅)
- [사용 방법](#사용-방법)
- [포트폴리오로 낼 때](#포트폴리오로-낼-때)
- [주의](#주의)
- [코드 읽는 순서](#코드-읽는-순서)

## 할 수 있는 일

「셀프호스팅」 열은 아래 [순서](#셀프호스팅)로 배포한 서버가 기준이다. 비고에 확인 방법이 따로 없는 「됨」은 그렇게 배포한 서버를 스텁(stub) 모델·mock `claude`·테스트용 인증서로 자동 검사한 것이다(폰 앱 행은 에뮬레이터). 내 주소로 직접 빌드한 앱을 실제 폰에 설치해 테스트하지는 않았다. 스텁 자리에 끼우는 [실제 모듈과 환경값](#4-값-넣기), 원본과의 [기능 비교](#피클과-비교)는 따로 있다.

| 기능 | 셀프호스팅 | 비고 |
|---|---|---|
| HTTPS 주소로 열기, 이메일 가입 | 됨 | 하위 도메인 셋과 인증서를 서버 안의 프록시가 맡는다 |
| 외부 OIDC 로 로그인 | 됨 | 같은 구성의 운영 서버가 쓴다([명세 09](docs/spec/09-login.md)). 서버 테스트는 mock OIDC 공급자로 한다. 새 서버에 내 OIDC 공급자(issuer)를 붙이는 절차는 테스트하지 않았다([키와 계정](docs/keys.md#외부-로그인oidc)) |
| 대화하기 | 됨 | 스텁 모델은 정해 둔 말만 알아듣는다 |
| 작업 컴퓨터와 아웃바운드 차단 | 됨 | AI 가 브라우저를 여는 격리된 컨테이너. 사설망과 서버 자신에는 접속하지 못한다 |
| 비밀번호 보관함(로그인·카드·비밀 정보) | 됨 | 테스트용 쇼핑몰의 로그인 입력칸을 채우는 데까지 |
| 내 Claude 구독으로 답하기 | 됨 | 같은 구성의 운영 서버에서 쓰고 있다. 새 서버에 토큰을 넣는 절차는 테스트하지 않았다([모델 브리지](docs/model-bridge.md)) |
| 폰 앱으로 쓰기 | 됨 | 내 주소로 빌드한 앱을 에뮬레이터에서 확인했다. 운영 서버에 접속하는 릴리스 앱은 실제 안드로이드 폰에 설치해 쓰고 있다. 내 주소로 직접 빌드한 앱을 실제 폰에 설치하는 것은 확인하지 않았다 |
| 어디까지 알아서 할지 정하기 | 됨 | |
| 내 PC 등록과 명령 실행 | 됨 | 운영 서버와 윈도우 11 PC 에서 설치 파일로 설치하고 등록해 명령 실행, 평소 쓰는 크롬의 열린 탭 목록을 확인했다. 화면 잠금, 듀얼 모니터, 절전 후 재연결은 실제 PC 에서 확인하지 않았다([내 PC](docs/pc-install.md)) |
| 화면을 보고 PC 프로그램 다루기 | 됨 | 운영 서버와 윈도우 11 PC 에서 메모장에 글 적기와, 승인한 뒤 카카오톡 「나와의 채팅」으로 보내기를 확인했다. 다른 프로그램, 듀얼 모니터, 화면 잠금은 확인하지 않았다. 내 PC 와 함께 켜져 있다(`PC_ENABLED=0` 으로 끈다) |
| 예약한 작업 | 됨 | 예약 시각을 당겨 확인했다 |
| 자동화: 「2시간마다」 같은 주기 | 됨 | `AUTOMATIONS_ENABLED=1`(값 없이 처음 띄우면 켜져 있다). 자동 검사에서 자동화를 만들고 시각을 당겨 알림 말풍선을 확인했다 |
| 자동화: 새 메일·일정·웹 페이지 | 됨 | `AUTOMATIONS_ENABLED=1`. mock 메일·일정·페이지를 쓰는 서버 테스트로 확인했다 |
| 실제 메일 서비스·웹 사이트에서 도는 자동화 | 확인 안 함 | 실제 메일 계정이나 외부 사이트에 연결해 테스트하지 않았다 |
| 아침 브리핑(메일 요약) | 됨 | 가입을 마치면 켜지고 매일 08:54 앞뒤 7분에 온다. mock Google 을 연결하고 시각을 당겨 확인했다. 브리핑은 메일을 읽기만 한다 |
| 실제 Google(지메일·캘린더) 연결 | 됨 | 운영 서버에서 실제 계정을 연결하고 메일 읽기를 확인했다. 내 OAuth 클라이언트가 필요하다([키와 계정](docs/keys.md)) |
| 실제 네이버 메일 연결 | 확인 안 함 | 계정이 필요하다([키와 계정](docs/keys.md)) |
| 실제 Microsoft(Outlook 메일·캘린더)·Google 드라이브 연결 | 확인 안 함 | 가짜 서버를 쓰는 테스트로 확인했다. 내 앱 등록이 필요하다([키와 계정](docs/keys.md)) |
| 앱이 뒤에 있을 때의 푸시 알림 | 됨 | 실제 Firebase 를 쓰는 스테이징과 에뮬레이터의 앱에서, 알림이 오고 누르면 그 대화가 열렸다. Firebase 프로젝트를 새로 만들어 넣는 절차는 테스트하지 않았다([키와 계정](docs/keys.md)) |
| 직접 조작(작업 컴퓨터 화면을 넘겨받기) | 됨 | [직접 조작](docs/operations.md#직접-조작). 브라우저로 live 화면을 열어 확인했고, 아이폰 앱은 시뮬레이터에서 확인했다 |
| 통화와 연습 전화 | 됨 | 음성 인식·합성은 서버의 CPU 가 한다([음성 게이트웨이](voice-gateway/README.md)). 전화 대행은 **연습 전화**이고, 회선 업체를 설정한 서버는 [실제 전화](docs/operations.md#실제-전화)를 건다. 걸어 온 전화는 받지 않는다 |
| 첨부(사진·동영상·파일·zip) | 됨 | PDF·문서·zip·사진은 풀이기가 연다. 스테이징과 에뮬레이터에서 사진·PDF·문서·zip 을 보내고 답을 확인했다. 동영상·음성은 [읽기 어댑터](#어댑터-더하기)가 읽는데, 지금은 스텁이라 내용을 읽지 못한다 |
| 받아쓰기(말로 입력칸 채우기) | 확인 안 함 | 에뮬레이터에서 버튼과 「알아듣지 못했어요」 안내까지 확인했다. 실제 기기의 음성 인식은 확인하지 않았다 |
| 휴대폰 주소록·캘린더 | 됨 | 주소록은 `PHONEBOOK_KEY` 가 있어야 켜진다. 에뮬레이터에서 주소록 연결·번호 찾기·끊기를 확인했다. 캘린더는 서버·앱 테스트로만 확인했다 |
| 지난 대화 검색 | 됨 | 에뮬레이터에서 확인했다 |
| 작업 진행 내역·한 일·취소 | 됨 | 에뮬레이터에서 확인했다 |
| 계정 삭제 | 됨 | `ACCOUNT_DELETION_ENABLED=1`(값 없이 처음 띄우면 켜져 있다). 켜기 전에 [계정 삭제](docs/operations.md#계정-삭제). 스테이징에서 새로 만든 계정 하나를 지워 확인했다 |
| 화면 언어(한국어·영어·일본어·번체 중국어·튀르키예어) | 됨 | 에뮬레이터에서 영어·일본어 주요 화면을 확인했다. 번체 중국어·튀르키예어는 테스트로 확인했다. 번역을 원어민이 검수하지는 않았다 |
| 번호로 피클 사용자 알아보기 | 됨 | `SMS_PROVIDER` 와 `PHONEBOOK_KEY` 를 정한 서버만. stub 문자로 에뮬레이터에서 인증·변경·찾기를 확인했다. 실제 문자 발송은 확인하지 않았다([번호 인증](docs/spec/17-phone-identity.md)) |
| 문서 만들기·고치기(docx·xlsx·pptx·pdf·hwpx) | 됨 | 작업 컴퓨터를 켠 서버에서 글과 표를 담은 새 파일을 만들고, 워드·엑셀·PPT·hwpx 는 고친 새 파일을 만든다. 그림·차트·수식을 넣지는 않는다. 안드로이드 에뮬레이터·아이폰 시뮬레이터에서 실제 모델로 docx·xlsx·pptx·pdf 를 만들고 내용을 열어 확인했다. hwpx 와 고치기는 서버 테스트로 확인했다 |
| 답장, 「이 말부터 지우기」 | 됨 | 지우기는 대화에서 안 보이게 할 뿐이다. 기억과 기록은 남고, 작업·보낸 것·예약은 취소되지 않으며, 되살릴 수 없다. 에뮬레이터·시뮬레이터에서 확인했다 |
| 앱 잠금, 화면 가리기 | 됨 | 기기에만 저장하는 설정이다. 앱 잠금은 기기 잠금이 있어야 켜지고, 백그라운드로 간 지 1분 뒤 잠근다. 에뮬레이터·시뮬레이터에서 지문·Face ID·PIN 으로 확인했다(아이폰의 암호로 풀기는 확인하지 않았다) |
| 왼쪽 메뉴(추가 대화·검색) | 됨 | 에뮬레이터·시뮬레이터에서 확인했다 |
| 목소리 미리 듣기 | 됨 | 합성 어댑터가 목소리를 둘 이상 내는 서버에서만 보인다. 안드로이드 에뮬레이터에서 재생을 확인했다. 아이폰의 실제 소리는 확인하지 않았다 |
| 연결한 앱마다의 공개 범위 | 됨 | Google·네이버 연결마다 「말하지 않음」(기본) 또는 「공개 범위에 따라」. 시뮬레이터에서 가짜 Google 연결로 범위를 바꾸고 유지되는 것을 확인했다 |
| 피클 모습 바꾸기 | 됨 | 단색·자음·모양. 아이폰 시뮬레이터에서 모습을 바꿔 저장되는 것을, 스테이징 자동 검사에서 다른 기기·연락처에 반영되는 것과 말로 바꾸기를 확인했다. 안드로이드 편집 화면은 확인하지 않았다 |
| 홈 화면 위젯(안드로이드·아이폰) | 됨 | 넓은 위젯에서 배경음악·빗소리·파도·음량·타이머를 다룬다(음원은 앱이 만든다). 안드로이드 에뮬레이터 런처에 올려 소리 버튼과 타이머를 확인했다(귀로 듣지는 않았다). 아이폰 시뮬레이터에서 이름·모습 표시, 모습을 바꾸면 반영, 로그아웃하면 비워짐을 확인했고 소리 버튼은 테스트와 빌드만 확인했다. 실제 기기의 홈 화면은 확인하지 않았다 |
| 공유 받기·공유하기·`pickle://`·기본 어시스턴트 | 됨 | 받은 것은 입력칸에 채우고 보내지 않는다. 바깥에서 부른 통화는 묻고 건다. 아이폰은 공유를 담아 두고 앱을 열면 채우며, 기본 어시스턴트는 안드로이드만 된다. 안드로이드 에뮬레이터에서 글·사진 받기, 계정 링크, 화면 캡처 공유, 어시스턴트 지정을 확인했다. 아이폰은 테스트와 빌드, 확장·스킴 등록까지만 확인했다 |
| [MCP 서버 연결](#mcp-서버-연결) | 됨 | 저장소의 가짜 MCP 서버로 연결·읽기·허락 뒤 쓰기·끊기를 확인했다. 실제 외부 서버에는 연결하지 않았다 |
| 하루 사용량 한도·티켓 | 됨 | 한도 표시와 티켓 받기·쓰기는 서버·앱 테스트로 확인했다 |
| 앱 안에서 티켓 사기 | 확인 안 함 | Google Play·App Store 결제를 쓴다([키와 계정](docs/keys.md#앱-안-결제티켓)). 시험용 스토어와 서버·앱 테스트로 확인했고, 실제 스토어로 결제해 확인하지 않았다 |
| 간편결제 | 스텁만 | 실제 업체는 아직 없다. 스텁은 돈을 옮기지 않는다 |
| 그림 만들기·고치기 | 스텁만 | [어댑터](#어댑터-더하기)와 스텁(단색 그림)이 있고 실제 업체는 아직 없다. 작업 컴퓨터를 켠 서버에서 만든다 |
| 동영상·음성 내용 읽기 | 스텁만 | 실제 업체는 아직 없다. 스텁은 파일을 읽지 않는다. 파일당 100MB 까지 |

아직 없는 것: 지원 메뉴가 없는 서버의 고객 지원(앱의 「나의 피클」에 「준비 중」으로 보인다). 아이폰 앱의 알림은 Apple Developer 유료 계정과 `PICKLE_PUSH=1` 빌드에서만 켜지고, 실제로 확인하지 않았다([내 앱 빌드](docs/own-app.md)).

아이폰 앱은 시뮬레이터에서 대화·통화·보관함·연락처·PC 를 확인했다. 첨부·받아쓰기·주소록·캘린더는 시뮬레이터에서, 보관함 키 옮기기는 실제 블루투스로 확인하지 않았다. 설정은 [아이폰 앱](docs/keys.md#아이폰-앱).

개발·테스트 환경에는 실제 사이트 대신 쓰는 **테스트용 쇼핑몰**과 mock 로그인·스텁 모델이 있다. 실제 결제도 외부 요청도 일어나지 않는다([개발 문서](docs/development.md)).

## 피클과 비교

「같음」은 업체·모델만 다른 것이고, 「다름」은 동작이 다르거나 빠진 것이다.

| 기능 | 피클 | 피클 클론 | 차이 |
|---|---|---|---|
| 채팅, 작업 카드, 답장 | 있음 | 같음 | |
| 첨부 | 20개, 파일당 100MB | 같음 | 동영상·음성의 내용은 읽지 못한다(읽기 업체가 스텁) |
| 받아쓰기 | 서버 또는 기기 음성 인식 | 같음 | 말하는 동안 글이 보인다. 서버 방식의 최대 길이는 600초(`DICTATION_MAX_SECONDS`) |
| 지난 대화 검색 | 낱말·날짜 | 같음 | |
| 대화 되돌리기 | 있음(동작은 확인 못 함) | 확인 못 함 | 화면에서만 지우고 기억·작업은 남는다 |
| 보관함 | 파일·페이지·사진·동영상 | 같음 | |
| 문서 만들기 | 워드·엑셀·PPT·PDF, 한글 | 같음 | 한글 파일은 `.hwpx` 로 만든다 |
| 그림 만들기·고치기 | 있음 | 스텁 | 실제 업체가 아직 없어 단색 그림이 나온다 |
| 피클과 통화 | 앱 안 음성 통화 | 같음 | 음성 인식은 Whisper, 합성은 Edge TTS(`start.sh` 의 CPU 음성 구성은 Supertonic). 한 통은 남은 사용량만큼이고 최대 2시간, 사용량 한도를 끈 서버(`USAGE_DAILY_UNITS=0`)는 `CALLS_MAX_MINUTES` 를 넣지 않으면 길이로 끊지 않는다. 전화망으로 걸어 온 전화는 받지 않는다 |
| 대신 전화 걸기 | 있음(하루 횟수 제한) | 같음 | 회선 업체를 설정하지 않으면 연습 전화(하루 10통). 실제 전화는 하루 3통·월 50분(환경값으로 바꾼다). 한 통 5분 |
| 웹에서 대신 일하기 | 클라우드 브라우저 | 같음 | 내 서버의 격리된 컨테이너에서 |
| 결제 전 확인 | 있음 | 같음 | |
| 예약한 작업 | 일회·반복, 아침 브리핑 | 같음 | 아침 브리핑은 가입을 마치면 켜져 있다 |
| 브라우저 직접 조작 | 있음 | 같음 | |
| 둘러보기 제안 카드 | 있음 | 같음 | |
| Google 메일·캘린더 | 읽기·보내기·정리, 일정 넣기·고치기·지우기 | 같음 | 메일은 휴지통까지이고 영구 삭제는 없다 |
| 네이버 메일 | 앱 비밀번호, 설정 맡기기 | 같음 | 메일은 읽기와 보내기만. 설정 맡기기는 작업 컴퓨터와 `NAVER_SETUP_ENABLED=1` 이 있어야 하고, 실제 네이버 화면으로는 확인하지 않았다 |
| 휴대폰 주소록·캘린더 | 연결 | 같음 | 주소록은 서버에 `PHONEBOOK_KEY` 가 있어야 한다 |
| Microsoft·Slack·Notion | 연결 | 같음 | 운영자가 환경값을 넣어야 보인다. Microsoft 는 Outlook 메일·캘린더를 직접 연결하고, Slack·Notion 은 [알려진 서비스](#알려진-서비스)다. 실제 서비스에는 연결하지 않았다 |
| 비밀번호·카드 보관 | 로그인·카드·비밀 정보, Link by Stripe | 같음 | Link by Stripe 같은 간편결제는 업체가 없어 스텁이다 |
| 피클끼리 대화 | 말 전하기, 상대의 답 알려 주기 | 같음 | |
| 연락처·그룹·차단 | 있음, 연락처에서 바로 부탁하기 | 같음 | |
| 번호로 피클 사용자 알아보기 | 있음 | 스텁 | 인증·찾기 구조는 같다. 문자 업체만 스텁이라 실제 문자는 가지 않는다 |
| 정보 공개 범위 | 사람별 네 단계, 연결한 앱별, 말하지 않는 것 | 같음 | 「말하지 않는 것」에는 기본 줄이 미리 들어 있다 |
| 화면 언어 | 한국어·일본어·영어 등(App Store 는 5개) | 같음 | 한국어·영어·일본어·번체 중국어·튀르키예어 |
| 피클 모습 | 단색·자음·모양, iOS 는 3D 생명체 | 다름 | 3D 생명체는 만들지 않음. 그림과 색은 자체 디자인 |
| 목소리 고르기·미리 듣기 | 있음 | 같음 | 합성 어댑터가 낸 목록에서 고른다. 목소리가 하나뿐이면 줄이 없다 |
| 홈 화면 위젯 | 있음 | 같음 | |
| 앱 잠금, 화면 가리기 | 있음 | 같음 | 아이폰은 앱 전환 화면만 가리고 스크린샷·녹화는 막지 못한다 |
| 알림 | 작업, 친구 요청·수락, 피클 대화 | 같음 | 푸시는 `FCM_SERVICE_ACCOUNT_JSON` 이 있어야 온다. 아이폰 앱의 알림과 잠금 화면 현황은 Apple Developer 계정(유료), Firebase 에 올린 APNs 키, `PICKLE_PUSH=1` 빌드가 있어야 켜지고, 실제로 확인하지 않았다 |
| 하루 사용량 한도·티켓 | 있음(지역마다 다름) | 같음 | 티켓은 Google Play·App Store 결제로 산다. 스토어 키가 없으면 시험용 스토어(스텁)이고, 실제 스토어 결제는 확인하지 않았다. 한도는 기본으로 켜져 있고 `USAGE_DAILY_UNITS` 로 바꾼다(0 이면 끔) |
| 장소에 따라 말 걸기 | 도착·출발, 먼 이동 | 같음 | 휴대폰에서 백그라운드 위치를 켠 사람에게만. 알림은 `FCM_SERVICE_ACCOUNT_JSON` 이 있어야 오고, 없으면 대화에만 남는다. 실제로 이동하며 확인하지는 않았다 |
| 시스템 통화 | 헤드셋·차량 단추로 통화 다루기 | 같음 | 안드로이드·아이폰. 실제 기기의 헤드셋·차량 단추로는 확인하지 않았다 |
| 친구와 초대 | 친구 요청, 추천 친구, 생일, 초대 링크 | 같음 | 초대는 카카오톡·LINE 등으로 보낸다. 링크 5개는 우리 값이고 만료는 `INVITE_LINK_TTL_DAYS` 를 넣을 때만 있다 |
| 구독 결제, 3D 월드·크리터, 미니앱·미니앱 스토어, PC 앱, 피클 메일, 영상·음악 만들기 | 있음 또는 확인 못 함 | 만들지 않음 | |
| 내 윈도우 PC 다루기 | 확인 못 함 | 있음 | 명령·파일·크롬·화면 |
| 새 메일·일정·웹 페이지로 시작하는 자동화 | 확인 못 함 | 있음 | 주기 실행 말고도 변화가 생기면 시작한다 |
| 셀프호스팅, 어댑터 교체 | 확인 못 함 | 있음 | 모델·메일·음성 같은 외부 모듈을 [환경값으로 고른다](#4-값-넣기) |

2027-01-01 에 원본의 도움말·안드로이드 앱·공개 자료와 이 저장소의 코드·명세를 비교했다. 원본은 지역과 버전에 따라 다를 수 있다. 「확인 못 함」은 공개 자료에서 찾지 못했다는 뜻이고 원본에 없다는 뜻이 아니다.

## 아키텍처

```mermaid
flowchart LR
  app["안드로이드 앱"] <-->|"HTTPS · WebSocket"| api["API 서버"]
  api <--> redis[("Redis<br>작업 큐 · 알림")]
  redis <--> worker["워커<br>대화 · 작업 그래프 · 자동화"]
  api --> db[("PostgreSQL<br>대화 · 작업 · 체크포인트")]
  worker --> db
  worker --> minio[("MinIO<br>결과 파일")]
  worker <--> model["언어 모델"]
  worker <--> bridge["모델 브리지<br>claude -p"]
  bridge <--> model
  worker -->|"만들기 · 지우기"| launcher["런처"]
  launcher --> box["작업 컴퓨터<br>일마다 새 컨테이너"]
  worker -->|"브라우저 조작"| box
  worker -->|"채우기 요청"| vault["비밀번호 보관소"]
  worker -->|"페이지 요청"| fetcher["fetcher<br>지켜보는 페이지 가져오기"]
  worker -->|"첨부 열기 · 문서 만들기"| extractor["풀이기<br>PDF · 문서 · zip · 사진"]
  worker <-->|"Streamable HTTP"| mcp["MCP 서버<br>운영자가 정한 목록"]
  worker <--> media["그림 · 동영상 · 음성<br>어댑터"]
  app <-->|"직접 조작"| live["화면 스트리밍"]
  live --> box
  app <-->|"통화 소리"| livekit["LiveKit"]
  livekit <--> voice["음성 에이전트"]
  voice <--> gateway["음성 게이트웨이<br>인식 · 합성"]
  voice <--> model
  api <-->|"WebSocket"| pc["내 PC 프로그램 · 크롬 확장"]
```

### 부탁 하나가 처리되는 순서

```mermaid
sequenceDiagram
  participant U as 앱
  participant A as API 서버
  participant W as 워커
  participant M as 모델
  participant C as 작업 컴퓨터

  U->>A: 「차 1개 주문해 줘」
  A->>A: 저장하고 대화 큐에 넣기
  A->>W: 큐에서 꺼내기
  W->>M: 최근 대화 + 쓸 수 있는 도구
  alt 도구 없이 답할 수 있음
    W-->>U: 피클의 말풍선
  else 컴퓨터를 써야 함
    W-->>U: 작업 카드
    W->>C: 새 컨테이너에서 브라우저 열기
    loop 일이 끝날 때까지
      W->>M: 지금 화면
      M-->>W: 다음 동작
      W->>C: 누르기 · 입력
      W-->>U: 진행 상황
    end
    W->>W: 카드와 작업 상태(체크포인트)를 DB 에 함께 저장
    W-->>U: 허락 카드 (주문하기 전에)
    U->>A: 「주문해 주세요」
    A->>W: 저장한 지점부터 이어 가기
    W->>C: 주문
    W-->>U: 결과
  end
```

워커가 앱에 보내는 이벤트는 DB 에 기록한 뒤 Redis 를 거쳐 API 서버가 WebSocket 으로 보낸다. 더 자세한 그림(전체 구성, 허락, 비밀번호 넣기)은 [docs/diagrams](docs/diagrams/README.md)에 있다.

### 구성 요소

| 폴더 | 역할 | 기술 |
|---|---|---|
| `android/` | 앱. 서버가 내려 주는 카드를 해석해 그린다 | Kotlin, Compose Multiplatform |
| `iosApp/` | 아이폰 앱. 지금은 시뮬레이터에서 로그인·온보딩·대화·카드·승인·통화·보관함·연락처·PC 까지 되고 홈 화면 위젯이 있다 | Swift, Compose Multiplatform |
| `server/apps/api` | 로그인, 메시지 받기, 실시간 전송 | TypeScript, Fastify, WebSocket |
| `server/apps/worker` | 대화 차례, 작업 그래프, 예약·자동화, 모델 호출 | LangGraph, BullMQ, Vercel AI SDK |
| `server/apps/voice` | 통화의 음성 에이전트(`voice` 컨테이너) | LiveKit |
| `server/apps/extractor` | 첨부 PDF·문서·zip·사진 열기, docx·xlsx·pptx·pdf 만들기(바깥 네트워크 없는 컨테이너) | TypeScript, poppler, ImageMagick, docx, ExcelJS, PptxGenJS, PDFKit |
| `server/apps/fetcher` | 지켜보는 웹 페이지의 글을 브라우저 없이 가져오기 | TypeScript |
| `server/apps/launcher` | 작업 컴퓨터 컨테이너 만들기·지우기 | Docker API |
| `server/apps/live` | 작업 컴퓨터 화면을 폰으로 스트리밍 | neko, WebRTC |
| `server/apps/vault-gate` | 비밀번호 보관소 앞의 게이트웨이 | TypeScript |
| `server/apps/claude-bridge` | 공식 `claude -p` 를 Anthropic Messages API 형식의 API 로 감싼다(OpenAI 호환 아님) | TypeScript, Claude Code |
| `server/packages/` | 서버가 함께 쓰는 코드(DB, 에이전트, 브라우저 조작, 음성, 규약 등). MCP 는 `core/src/mcp`, 그림·동영상·음성 어댑터는 `core/src/media` | Drizzle, Playwright |
| `computer-image/` | 작업 컴퓨터 이미지 | Chromium |
| `pc/agent`, `pc/extension` | 내 PC 프로그램과 크롬 확장 | TypeScript, Chrome 확장 |
| `voice-gateway/` | 음성 인식과 합성. CPU 컨테이너(`voice-cpu`) 또는 Apple silicon mac | Python, Whisper, Supertonic 3, Qwen3-TTS |
| `schema/` | 서버와 앱이 함께 지키는 카드·이벤트 형식 | JSON Schema |
| `deploy/vault-node` | 비밀번호를 복호화하는 보관소의 배포와 테스트 | Docker |
| `deploy/proxy` | HTTPS 와 하위 도메인(`proxy` 컨테이너) | Caddy |
| `deploy/egress`, `deploy/live-firewall.sh` | 작업 컴퓨터·fetcher 의 아웃바운드 차단(`egress-guard`) | 호스트 방화벽 |
| `start.sh`, `deploy/`, `docker-compose*.yml` | 실행과 배포. PostgreSQL, Redis, MinIO, LiveKit, coturn 도 함께 실행한다 | Docker Compose |

### 왜 이렇게 했나

| 설계 | 이유 | 명세 |
|---|---|---|
| 격리된 컴퓨터 | AI 가 여는 웹 페이지는 믿을 수 없다. 일마다 새 컨테이너를 만들고, Docker 를 다루는 권한은 런처에만 준다 | [01](docs/spec/01-first-slice.md) |
| 허락 | 주문·전송처럼 되돌리기 힘든 일은 사람이 마지막에 정한다. 기다리는 동안 일은 멈춰 있고 나중에 눌러도 이어 간다 | [02](docs/spec/02-autonomy.md) |
| 비밀번호 보관함 | 비밀번호는 모델에게 보여 주지 않는다. 폰에서 암호화하고, 쓸 때 브라우저의 입력칸에만 채운다. 새 휴대폰에는 두 기기가 가까이 있을 때만 키를 옮긴다 | [03](docs/spec/03-vault.md) |
| 교체 가능한 어댑터 | 모델·보관소·메일·음성·로그인 방식·그림·동영상 같은 외부 의존성을 인터페이스 뒤에 두어, 테스트에서는 mock 을 끼우고 나중에 다른 구현으로 교체한다 | [03 §13](docs/spec/03-vault.md#13-어댑터), [06 §12](docs/spec/06-proactive.md#12-어댑터), [07 §14](docs/spec/07-calls.md#14-어댑터), [09](docs/spec/09-login.md), [18 §4](docs/spec/18-remaining.md#4-이미지-만들기-동영상음성-읽기) |
| 내 PC | 서버의 빈 컴퓨터에는 내 파일도 로그인도 없다. 판단은 서버가 하고, 실행과 「허락이 필요한가」 판정은 PC 가 한다 | [08](docs/spec/08-my-pc.md) |
| 화면 다루기 | 명령·파일·크롬으로 안 되는 프로그램만 화면으로 한다. 허락한 프로그램의 창만 찍고, 무엇을 만질 수 있는지는 PC 가 정한다 | [10](docs/spec/10-computer-use.md) |
| 자동화 | 메일은 시작 신호일 뿐이고 메일 글은 도구를 가진 모델에게 넘기지 않는다. 사용자가 적은 주소로 나가는 fetcher 에는 DB·Redis·비밀값을 주지 않는다 | [11](docs/spec/11-automations.md) |
| 작업 그래프와 체크포인트 | 작업은 LangGraph 그래프로 돈다. 사람을 기다리며 멈출 때 상태를 DB 에 저장하고 답이 오면 그 지점부터 이어 간다 | [12](docs/spec/12-task-engine.md) |

## 셀프호스팅

```mermaid
flowchart LR
  s["./start.sh"] --> a["앱 빌드<br>(localhost)"] --> d[도메인·DNS] --> c[.env] --> r["서버에서 ./start.sh"] --> e["앱 빌드<br>(도메인)"]
```

```mermaid
flowchart LR
  app[앱·PC 프로그램] -->|"443"| proxy["프록시<br>Let's Encrypt"]
  proxy -->|"api.도메인"| api
  proxy -->|"live.도메인"| live["live(직접 조작)"]
  proxy -->|"livekit.도메인"| livekit["livekit(통화)"]
```

서버 구성은 운영과 같은 파일(`docker-compose.prod.yml` 과 `live`·`voice`)이고, 다른 것은 환경 파일의 값뿐이다.

### 도메인 없이 이 컴퓨터에서

값을 하나도 넣지 않으면 모든 기능이 [스텁](#스텁stub-모델)으로 `localhost` 에 뜬다.

| 준비물 | |
|---|---|
| 서버 | Docker Desktop(mac·Windows) 또는 Docker Engine(Linux), Compose 2.24 이상, Git, `openssl`, 디스크 여유 약 25GB(Docker Desktop 은 Settings → Resources 의 가상 디스크), Docker 메모리 8GB(4GB 면 `.env` 에 `CALLS_ENABLED=0`) |
| 앱 | JDK 17 이상, Android SDK(플랫폼 36), Android 에뮬레이터 또는 USB 디버깅을 켠 폰 |

1. 서버를 띄운다. 처음에는 오래 걸리고, 끝나면 **초대 코드**를 보여 준다.

```sh
git clone https://github.com/farrar142/pickle-clone.git   # 고쳐서 배포할 거면 내 포크
cd pickle-clone
./start.sh
```

2. 에뮬레이터를 켜거나 폰을 USB 로 꽂고, 저장소 폴더에서 앱을 빌드해 설치한다. 주소는 `127.0.0.1` 이 아니라 `localhost` 로 적는다.

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"   # Linux 는 $HOME/Android/Sdk
export PATH="$PATH:$ANDROID_HOME/platform-tools"
(cd android && ./gradlew assembleProdDebug -Ppickle.serverUrl=http://localhost:18420 -Ppickle.liveUrl=http://localhost:18421)
adb install -r android/app/build/outputs/apk/prod/debug/app-prod-debug.apk
./scripts/adb-reverse.sh
```

3. 앱에서 초대 코드와 아무 메일 주소로 가입한다. 확인 코드는 이 컴퓨터의 `http://127.0.0.1:8025` 에 온다.

`adb-reverse.sh` 는 앱이 쓰는 포트(api, 직접 조작, 통화, 가짜 Google·MCP 승인 화면)를 잇는다. 에뮬레이터나 폰을 다시 켜거나 케이블을 다시 꽂으면 또 실행한다. 기기가 둘 이상이면 `-s <기기>` 를 붙인다. APK 는 ARM 용이다. GitHub Releases 의 릴리스 APK 는 빌드할 때 정한 `https` 주소에만 붙으므로 `localhost` 서버에는 쓸 수 없다.

#### Windows

서버는 WSL2(Ubuntu)에서, 앱은 Windows 의 PowerShell 에서 빌드한다. Docker Desktop 은 WSL2 백엔드를 쓰고 Settings → Resources → WSL integration 에서 그 배포판을 켠다.

1. WSL2 터미널에서 위 1번을 실행한다. 저장소는 `/mnt/c` 가 아니라 WSL 의 홈에 받는다.
2. Android Studio 를 설치하고 PowerShell 에서 저장소를 한 번 더 받아 빌드한다.

```powershell
git clone https://github.com/farrar142/pickle-clone.git
cd pickle-clone\android
$env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk"
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
.\gradlew.bat assembleProdDebug "-Ppickle.serverUrl=http://localhost:18420" "-Ppickle.liveUrl=http://localhost:18421"
$adb = "$env:ANDROID_HOME\platform-tools\adb.exe"
& $adb install -r app\build\outputs\apk\prod\debug\app-prod-debug.apk
18420,18421,7880,7881,18494,55409,3478 | ForEach-Object { & $adb reverse "tcp:$_" "tcp:$_" }
```

### 도메인으로 운영

| 어디서 | 하는 일 |
|---|---|
| 서버(리눅스) | Docker 준비, 포트, `.env`, `./start.sh` (아래 1·3~6) |
| 도메인 업체의 화면 | DNS (2) |
| 내 컴퓨터 | 앱 빌드와 설치 (7) |

아래는 값을 넣어 그 기능을 실제로 쓸 때 필요하다.

#### 준비물

| 항목 | 내용 |
|---|---|
| 도메인 | DNS 레코드를 직접 넣을 수 있는 것 |
| 모델 | [키와 계정](docs/keys.md#모델)의 API 키·구독 토큰·로컬 모델 가운데 하나 |
| 메일 발송 계정(SMTP) | 가입 확인 메일을 보낸다. Gmail·네이버의 앱 비밀번호나 Resend·SendGrid·SES([만드는 법](docs/keys.md#메일-보내기smtp)) |
| 서버 | 공인 IP 가 있는 리눅스 한 대. [Docker Engine 과 Compose 플러그인](https://docs.docker.com/engine/install/), Git, `openssl`. `sudo usermod -aG docker $USER` 뒤 다시 로그인해 `sudo` 없이 `docker` 가 돌게 한다 |
| 디스크·메모리 | 디스크는 이미지와 빌드 캐시 약 15GB 에, 첨부를 받으려면 남아 있어야 하는 10GB(`ATTACHMENT_DISK_FLOOR_BYTES`)를 더해 약 25GB. 메모리는 4GB 이상(통화까지 쓰면 8GB). 작업 컴퓨터는 일 하나에 메모리 최대 1.5GB 를 더 쓴다. `.env` 에 `COMPUTER_ENABLED=0` 을 적으면 끈다(브라우저 작업·결과 문서·내 PC 에 일 시키기를 못 한다) |
| 앱 빌드 | JDK 17 이상, Android SDK |

집 컴퓨터는 공유기에서 포트 열기가 되는 경우에만 서버로 쓸 수 있다. 통신사가 공인 IP 를 주지 않으면 안 되고, 집 IP 가 바뀌면 DNS 레코드를 다시 고치기 전까지 끊긴다.

#### 1. 포크하고 받기

GitHub 에서 이 저장소를 「Fork」 한 뒤 서버에서(이 컴퓨터에서 쓰던 데이터는 옮겨 가지 않는다):

```sh
git clone https://github.com/<내 계정>/pickle-clone.git
cd pickle-clone
```

#### 2. 도메인 사고 DNS 넣기

| 이름 | 종류 | 값 | 쓰는 곳 |
|---|---|---|---|
| `api.<도메인>` | A | 서버의 공인 IP | 앱·PC 프로그램·메일의 링크 |
| `live.<도메인>` | A | 서버의 공인 IP | 직접 조작 |
| `livekit.<도메인>` | A | 서버의 공인 IP | 통화 |

#### 3. 포트 열기

서버의 방화벽과, 있으면 업체의 보안 목록이나 공유기에서 연다.

| 포트 | 쓰는 곳 | 언제 |
|---|---|---|
| 80/tcp, 443/tcp | HTTPS 와 인증서 발급·갱신 | 항상 |
| 3478/udp·tcp | 직접 조작 | 항상 |
| 7881/tcp, 7882/udp | 통화 | 통화를 끄지 않으면(`CALLS_ENABLED=0` 으로 끈다) |

릴레이 포트(61000-61099/udp)와 7880 은 열지 않는다.

#### 4. 값 넣기

저장소 폴더의 `.env` 에 실제로 쓸 것만 적고 `./start.sh` 를 다시 실행한다. 비밀값(DB 비밀번호, 세션 키, 보관소 키 등)은 `start.sh` 가 만든다.

```
PICKLE_DOMAIN=<내 도메인>

MAIL_PRESET=gmail
MAIL_USER=<메일 주소>
MAIL_PASSWORD=<앱 비밀번호>

ANTHROPIC_API_KEY=<내 키>

FEEDBACK_EMAIL=<의견 받을 메일 주소>
```

| 기능 | 넣을 환경값 | 실제 모듈 | 값이 없으면 |
|---|---|---|---|
| 주소 | `PICKLE_DOMAIN` | Caddy, Let's Encrypt | `http://localhost:18420` |
| 메일 발송 | `MAIL_PRESET`, `MAIL_*`([`.env.example`](.env.example)) | `gmail` · `naver` · `resend` · `sendgrid` · `ses` · `custom`(그 밖의 SMTP) | 시험용 메일함 `http://127.0.0.1:8025`. 도메인이 있어도 가입 메일이 실제로 가지 않는다 |
| 모델 | 아래 [모델](#모델-고르기) | Claude API · Claude 구독(`claude -p` 브리지) · Gemini · 로컬 모델(Ollama) | [스텁 모델](#스텁stub-모델) |
| Google 메일·일정 | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Gmail API, Google Calendar API | 가짜 Google(`127.0.0.1:18494`) |
| Google 드라이브 | `GOOGLE_DRIVE_ENABLED=1` | Google Drive API | 연결 화면에 스위치가 없다 |
| Microsoft 메일·일정 | `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | Microsoft Graph | 연결 목록에 없다 |
| 네이버 메일 | `NAVER_IMAP_HOST=imap.naver.com` | 네이버 IMAP | 가짜 메일 서버 |
| 문자 | `SMS_PROVIDER` | 없음(직접 추가) | `stub`. 코드를 api 로그에 남긴다 |
| [MCP](#mcp-서버-연결) | `MCP_SERVERS_FILE` | 원격 MCP 서버(Streamable HTTP) | 가짜 MCP 서버 둘(승인 화면 `127.0.0.1:55409`) |
| [서비스 목록](#연결-화면의-서비스-목록) | `CONNECT_CATALOG_FILE`, `CONNECT_CATALOG_ICONS_DIR` | 없음(직접 적는다) | 지어낸 이름의 예시 목록 |
| 날씨·길 찾기·교통 | `WEATHER_PROVIDER`, `ROUTE_PROVIDER`, `MAP_PROVIDER`, `PLACE_PROVIDER`(`google`), `GOOGLE_MAPS_API_KEY`, `TMAP_APP_KEY`(국내 길 찾기) | Google Maps Platform(Geocoding, Weather, Routes, Static Maps), TMAP(경로·대중교통·장소 검색) | 웹 검색. `stub` 을 적으면 시험용 결과 |
| 그림 만들기 | `IMAGE_PROVIDER`, `IMAGE_API_KEY` | 없음(직접 추가) | `stub`(단색 시험용 그림) |
| 동영상·음성 읽기 | `MEDIA_READER_PROVIDER`, `MEDIA_READER_API_KEY` | 없음(직접 추가) | `stub`(파일 내용을 읽지 않는 시험용 결과) |
| 금융 계좌 읽기 | `FINANCE_PROVIDER` | 없음(직접 추가) | `stub`(시험용 계좌). `PICKLE_STUB=off` 면 화면에 없다 |
| 티켓 사기 | `PLAY_BILLING_*`, `APPSTORE_*`([키와 계정](docs/keys.md#앱-안-결제티켓)) | Google Play Developer API, App Store Server API | 시험용 스토어(결제 없이 티켓). `PICKLE_STUB=off` 면 구매가 없다 |
| 간편결제 | `WALLET_PROVIDER` | 없음(직접 추가) | `stub`(시험용 결제 수단). `PICKLE_STUB=off` 면 화면에 없다 |
| 첨부 파일 검사 | `FILE_SCANNER_PROVIDER` | 없음(직접 추가) | 검사하지 않는다 |
| 실제 전화 | `PHONE_LINE=sip`, `PHONE_CARRIER`, `PHONE_SIP_*`([실제 전화](docs/operations.md#실제-전화)) | SIP 회선(`PHONE_CARRIER=koreaaitel`) | 연습 전화 |
| 음성 인식·합성 | `VOICE_API_URL` | 음성 게이트웨이: CPU 컨테이너(Whisper, Supertonic 3) 또는 Apple silicon mac(Whisper, Qwen3-TTS) | 서버 CPU 의 `voice-cpu` 컨테이너 |
| 통화 합성 음성 | `VOICE_TTS_PROVIDER` | `edge`(Edge TTS, 안 되면 게이트웨이) · `mac`(게이트웨이) | `edge`. `start.sh` 로 CPU 음성을 켜면 `mac` 을 적는다 |
| 푸시 알림 | `FCM_SERVICE_ACCOUNT_JSON` | Firebase Cloud Messaging | 앱이 켜져 있는 동안 WebSocket |
| 개인정보 요청 메일·처리방침 | `PRIVACY_EMAIL`, `PRIVACY_POLICY_URL`(https) | 운영자의 메일 주소와 처리방침 페이지 | 「데이터와 개인 정보」에 그 줄이 없다. 남이 쓰는 서버의 운영자는 둘 다 넣는다 |

메일·일정을 읽는 모델은 `PERSONAL_DATA_PROVIDERS` 에 적은 것만이고 비우면 `local` 이다. 로컬 모델 없이 쓰려면 `bridge`·`gemini`·`anthropic` 가운데 쓰는 것을 적는다.

##### 사용 한도

기본이 「없음」이면 막지 않는다. `ADMIN_USERS` 를 둔 서버는 `/admin` 의 「한도」에서 값을 고칠 수 있다. 화면에서 저장한 값이 환경값을 이기고, 「환경값 사용」으로 되돌리면 다시 환경값을 따른다.

| 한도 | 환경값 | 기본 |
|---|---|---|
| 받아쓰기 한 번의 초 | `DICTATION_MAX_SECONDS` | 600(최대) |
| 앱 통화 한 통의 분 | `CALLS_MAX_MINUTES` | 없음. `USAGE_DAILY_UNITS` 를 켠 서버는 남은 사용량까지(최대 2시간) |
| 동시 앱 통화 | `CALLS_MAX_CONCURRENT` | 없음. 음성 게이트웨이의 `VOICE_MAX_SESSIONS`(4)는 그대로 |
| 사용자마다 1분에 거는 통화 | `CALLS_STARTS_PER_MINUTE` | 없음 |
| 초대 링크 수 | `INVITE_LINK_MAX` | 5 |
| 초대 링크 만료(일) | `INVITE_LINK_TTL_DAYS` | 없음 |
| 제안 새로 고침(하루) | `EXPLORE_REFRESHES_PER_DAY` | 없음 |
| 화면 넘겨받기 잡기·조작(초) | `TAKEOVER_HOLD_SECONDS`, `TAKEOVER_DRIVE_SECONDS` | 없음. 작업 컴퓨터의 수명(`COMPUTER_MAX_AGE_SECONDS`, 3600)까지 |
| 문제 신고(하루) | `REPORTS_PER_DAY` | 없음 |
| 음성 게이트웨이의 동시 자리(통화·받아쓰기) | `VOICE_MAX_SESSIONS` | 4 |
| 동시 받아쓰기(음성 게이트웨이 전체) | 고정 | 2 |
| 작업 컴퓨터의 최대 나이(초) | `COMPUTER_MAX_AGE_SECONDS` | 3600 |
| 금고에 맡긴 한 번 쓰는 값(계정마다, 24시간 뒤 만료) | 고정 | 100 |

##### 모델 고르기

여러 값을 넣으면 위의 것이 먼저다.

| 순서 | 모듈 | 넣을 환경값 |
|---|---|---|
| 1 | Claude 구독(브리지) | `.env.claude-bridge` 의 `CLAUDE_CODE_OAUTH_TOKEN` |
| 2 | Gemini | `GEMINI_API_KEY` |
| 3 | Claude API | `ANTHROPIC_API_KEY` |
| 4 | 로컬 모델(Ollama) | `LOCAL_MODEL_URL`. Claude API 와 함께 넣으면 Gemini 하루 한도 넘침과 메일·일정 읽기만 맡는다 |

키를 만드는 법은 [키와 계정](docs/keys.md#모델).

##### 새 업체 붙이기

| 기능 | 고치는 파일 |
|---|---|
| 메일 | 다른 SMTP 는 `MAIL_PRESET=custom`. 프리셋 추가는 `server/apps/api/src/mail/config.ts` |
| 모델 | `server/packages/agent/src/providers.ts` 의 `ModelProvider` |
| Google | `server/packages/core/src/connect/google.ts` |
| 네이버 메일 | `server/packages/core/src/connect/imap.ts` |
| 금융 계좌 | `server/packages/core/src/connect/finance/index.ts` |
| 첨부 파일 검사 | `server/packages/events/src/fileScan.ts` |
| 간편결제 | `server/packages/core/src/purchase/wallet.ts` |
| 티켓 결제 스토어 | `server/packages/core/src/purchase/appStores.ts`, `server/packages/core/src/purchase/ticketStore.ts` |
| 날씨·길 찾기·교통 | `server/packages/core/src/travel/services.ts` |
| 문자 | `server/packages/events/src/sms.ts`, `server/packages/protocol/src/phoneIdentity.ts` |
| MCP | 코드 없이 서버 목록 파일 |
| 그림, 동영상·음성 읽기 | [`server/packages/core/src/media/`](#어댑터-더하기) |
| 실제 전화 | `server/packages/protocol/src/phoneSettings.ts`, `server/packages/voice/src/sip.ts` |
| 통화의 음성 | `server/apps/voice/src/tts.ts`, `server/packages/voice/src/speechGateway.ts` |
| 푸시 알림 | `server/packages/core/src/notify/push.ts` |

값 하나를 넣으면 그 기능이 모든 계정에서 실제로 바뀐다. 내 PC 는 켜져 있고 `PC_ENABLED=0` 으로 끈다.

##### 넣지 않은 기능

`PICKLE_STUB` 은 첫 `./start.sh` 전에 `.env` 에 적는다.

| `PICKLE_STUB` | 값이 없는 기능 |
|---|---|
| `off`(남이 가입하는 서버) | 끈다. 도메인과 메일 계정이 없으면 뜨지 않는다 |
| `auto`(기본, 혼자 시험) | 스텁. 가입 메일은 서버의 `127.0.0.1:8025` 에만 온다(`ssh -L 8025:127.0.0.1:8025 <서버>`). Google·MCP 의 가짜 승인 화면은 서버 안에만 열려 폰에서는 연결되지 않는다. 모델 답에는 「(시험용)」이 붙는다. 전화번호 로그인·초대 대기 신청의 문자 코드는 api 로그에 남는다(처음 띄운 서버) |

`auto` 로 띄운 뒤 `off` 로 바꿀 때는 `./start.sh compose down` 을 먼저 하고 값을 고친다.

`MAIL_*` 가 일부만 있으면 `start.sh` 가 무엇을 넣어야 하는지 알려 주고 멈춘다. 실행이 끝나면 기능마다 스텁인지 실제인지 보여 준다. `FEEDBACK_EMAIL` 은 앱의 「의견 보내기」가 여는 메일의 받는 사람이다. 비우면 메뉴가 없고, 바꿔도 앱은 다시 빌드하지 않는다.

`PICKLE_STUB` 이 생기기 전에 띄운 서버는 `off` 다.

아래 기능은 `start.sh` 가 켜지 않는다(자동화는 값 없이 처음 띄운 서버만 켜져 있고, `0` 을 적으면 끈다). 쓰려면 `.env` 에 더한다.

| 기능 | `.env` 에 적는 것 | 더 필요한 것 |
|---|---|---|
| 자동화 | `AUTOMATIONS_ENABLED=1` | 새 메일·일정은 [계정 연결](docs/keys.md#외부-계정) |
| 외부 OIDC 로그인 | `LOGIN_METHODS=oidc,password`, `OIDC_PROVIDERS` 와 `OIDC_<이름>_*` | [OIDC 공급자 설정](docs/keys.md#외부-로그인oidc) |
| 번호 인증(`PICKLE_STUB=off` 일 때) | `SMS_PROVIDER=stub` | [번호 인증](docs/operations.md#번호-인증) |

#### 5. 실행

```sh
./start.sh
```

직접 조작과 통화의 주소·토큰·TURN 값은 도메인에서 만들고, 방화벽 규칙도 적용한다(재부팅하면 다시 적용한다). 3478 이 오는 주소가 서버가 밖으로 나갈 때 쓰는 주소와 다르면 `.env` 의 `LIVE_TURN_IP` 를 고친다.

처음에는 이미지를 빌드하느라 오래 걸린다. 끝나면 서버 주소와 **초대 코드**를 보여 준다. 초대 코드를 아는 사람은 가입할 수 있고, 모델 요금은 서버 운영자에게 나온다.

#### 6. 확인

```sh
curl https://api.<도메인>/healthz                       # {"status":"ok"}
./start.sh compose run --rm api mail-test <받는 주소>    # 메일이 가는지
./start.sh compose run --rm worker keys-check            # 모델 값이 맞는지(값은 출력하지 않는다)
```

#### 7. 내 앱 빌드

내 컴퓨터(JDK 17 이상, Android SDK)의 `android/` 에서 내 주소와 내 설치 ID 를 넣어 빌드해 `adb install -r` 한다([Android 앱](docs/development.md#android-앱)). `localhost` 로 빌드한 앱을 쓰고 있었으면 같은 명령의 주소만 바꿔 다시 빌드해 덮어 설치하고, 새 서버에 다시 가입한다(`adb reverse` 는 필요 없다). 빌드한 앱에서 초대 코드와 메일 주소로 가입한다. 내 주소로 직접 빌드한 앱은 에뮬레이터로 확인했고, 실제 폰에 설치해 테스트하지는 않았다.

```sh
cd android
./gradlew assembleProdDebug -Ppickle.serverUrl=https://api.<도메인> -Ppickle.liveUrl=https://live.<도메인> -Ppickle.applicationId=<내 것.앱 이름>
```

`.env` 에 넣는 「서명 키의 SHA256」은 그 APK 를 서명한 키의 지문이다.

| 빌드 | 서명 키 |
|---|---|
| 위 명령(로컬 빌드) | 저장소의 공개 키 `android/app/pickle-debug.keystore`(`~/.android/debug.keystore` 가 아니다) |
| 포크의 GitHub Actions | 비밀 `ANDROID_KEYSTORE_BASE64` 등에 넣은 내 키. 비워 두면 위의 공개 키 |

지문은 만들어진 APK 에서 읽는다. `apksigner` 는 Android SDK 의 `build-tools/<버전>/` 에 있고, 출력의 `certificate SHA-256 digest` 값을 그대로 적는다. 저장소의 공개 키 지문은 서버에 이미 들어 있어 `ASSETLINKS_EXTRA_SHA256` 은 내 키로 서명할 때만 필요하다.

```sh
apksigner verify --print-certs app/build/outputs/apk/prod/debug/app-prod-debug.apk
```

내 설치 ID 와 서명 지문은 `.env` 에 적고 `./start.sh` 를 다시 실행한다([자기 앱 빌드](docs/own-app.md) — 포크의 GitHub Actions 로 릴리스 APK 를 배포하는 방법도 여기 있다). `https://api.<도메인>/.well-known/assetlinks.json` 에 두 값이 보이면 된다.

```
ANDROID_PACKAGE=<내 것.앱 이름>
ASSETLINKS_EXTRA_SHA256=<내 키로 서명할 때만: 그 키의 SHA256 지문>
```

앱을 보고 있는 동안에는 어느 탭이든 알림을 띄우지 않고 결과를 채팅에 보여 준다. 백그라운드이거나 꺼진 앱에 알림을 보내려면 `FCM_SERVICE_ACCOUNT_JSON`([Firebase](docs/keys.md#firebase푸시-알림))이 필요하다. 비어 있으면 백그라운드의 앱은 안드로이드가 곧 멈춰 작업 끝·예약 알림이 오지 않는다. 홈으로 나가는 순간 답을 기다리던 허락·입력 요청과 걸려 오는 중인 연습 전화만 알린다.

### 수정 후 재배포

코드나 `.env` 를 고친 뒤 `./start.sh` 를 다시 실행한다. 이미 만든 비밀값과 데이터는 덮어쓰지 않는다. `git pull` 로 새 버전을 받은 뒤에도 같다.

| 할 일 | 명령 |
|---|---|
| 로그 | `./start.sh compose logs -f api worker` |
| 초대 코드 더 만들기 | `./start.sh compose run --rm api invite` |
| 계정 보기 | `./start.sh compose run --rm api account list` |
| 복구 코드 내주기 | `./start.sh compose run --rm api account recover <이메일>` |
| 계정의 로그인 모두 끊기 | `./start.sh compose run --rm api account logout <id>` |
| 더한 이메일 로그인 지우기(다른 로그인 방법이 있는 계정만) | `./start.sh compose run --rm api account remove-email <이메일>` |
| 인증한 전화번호 풀기 | `./start.sh compose run --rm api account release-phone <번호>` |
| 문자 코드 발송 수 비우기 | `./start.sh compose run --rm api account reset-sms <id 또는 이메일>` |
| 가입 대기자에게 초대 보내기 | `./start.sh compose run --rm api waitlist --count <수>` |
| 끄기 | `./start.sh compose down` |
| 데이터까지 지우기(되돌릴 수 없다). 계정의 작업 컴퓨터 파일도 지운다 | `./start.sh compose down -v` |

관리자 화면(`/admin`)은 `.env` 의 `ADMIN_USERS` 에 `account list` 의 계정 id 를 적고(쉼표) `./start.sh` 를 다시 돌리면 열린다. 그 계정은 서버에 켠 외부 로그인이나 이메일·비밀번호(메일 코드까지)로 들어온다([명세](docs/spec/24-admin.md)).

#### 포크의 main 에 push 하면 자동 배포

`main` 에 push 하면 [deploy](.github/workflows/deploy.yml) 워크플로가 서버에 ssh 로 들어가 그 커밋을 받고 `./start.sh` 를 돌린다. 실패하면 워크플로가 빨갛게 끝나고 이전에 배포한 커밋으로 되돌린다. 아래 값을 넣지 않으면 아무것도 하지 않는다.

| 순서 | 할 일 |
|---|---|
| 1 | 위 「도메인으로 운영」 1~6번으로 서버에 포크를 clone 해 한 번 배포한다 |
| 2 | 배포에만 쓸 ssh 키를 만든다: `ssh-keygen -t ed25519 -N '' -f deploy_key`. `deploy_key.pub` 을 서버 계정의 `~/.ssh/authorized_keys` 에 더한다 |
| 3 | 포크의 Settings → Secrets and variables → Actions 에 아래 값을 넣는다 |
| 4 | 포크의 Actions 탭에서 워크플로를 켠다 |
| 5 | `main` 에 push 하고 Actions 의 deploy 결과를 본다 |

| 이름 | 종류 | 값 |
|---|---|---|
| `DEPLOY_HOST` | Secret | 서버 주소 |
| `DEPLOY_USER` | Secret | `docker` 를 쓸 수 있는 서버 계정 |
| `DEPLOY_SSH_KEY` | Secret | `deploy_key` 파일의 내용 |
| `DEPLOY_KNOWN_HOSTS` | Secret | 내 컴퓨터에서 `ssh-keyscan <서버 주소>` 의 출력. 서버의 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` 지문과 같은지 확인한다 |
| `DEPLOY_DIR` | Variable | 서버의 저장소 폴더. 비우면 `pickle-clone`(계정의 홈 아래) |

서버에서 직접 고친 파일은 push 한 내용과 겹치면 배포가 실패한다.

`.env` 와 `.env.*` 에는 비밀값이 있다. 커밋하지 않고, 서버를 옮길 때는 데이터 볼륨과 함께 옮긴다. 잃으면 저장된 비밀번호와 파일을 읽지 못한다.

### 스텁(stub) 모델

모델 값(API 키, 구독 토큰, 로컬 모델)이 없으면 쓴다. [정해 둔 말](docs/dev-llm.md)만 알아듣고 답 앞에 「(시험용)」이 붙는다. 로그인·주문·결제를 해 볼 [테스트용 쇼핑몰](docs/dev-llm.md#셀프호스팅)이 함께 실행된다.

### 내 Claude 구독으로

`claude setup-token` 의 값을 `.env.claude-bridge` 에 넣고 `./start.sh` 를 실행한다. 모든 계정이 구독 모델을 쓴다. 구독 주인만 쓰는 서버에서 켠다([쓰기 전에](docs/model-bridge.md#쓰기-전에)).

```
CLAUDE_CODE_OAUTH_TOKEN=<값>
```

### MCP 서버 연결

스텁으로 띄웠으면 「나의 피클」 → 「연결된 앱 및 서비스」에 시험용 서버 둘이 있다. 「Notion (시험용)」은 연결을 누르면 나오는 가짜 승인 화면에서 허용하고, 「토큰 시험」에는 `dev-mcp-token` 을 붙여 넣는다.

원격 MCP 서버(Streamable HTTP)를 연결한다. 운영자는 JSON 파일에 서비스를 적고, 사용자는 채팅에서 서버 주소를 말해 직접 더한다(`MCP_USER_SERVERS=0` 이면 끈다). 로컬(stdio) 서버는 받지 않는다.

```json
[
  { "id": "docs", "name": "Docs", "url": "https://mcp.example.com/mcp", "auth": "oauth" },
  { "id": "tickets", "name": "Tickets", "url": "https://tickets.example.com/mcp", "auth": "token" },
  { "id": "chat", "name": "Chat", "url": "https://chat.example.com/mcp", "auth": "oauth", "clientIdEnv": "CHAT_CLIENT_ID", "clientSecretEnv": "CHAT_CLIENT_SECRET" }
]
```

| 항목 | 값 |
|---|---|
| `id` | `[a-z0-9-]` 1~16자, 겹치지 않게 |
| `name` | 화면에 보이는 이름, 40자까지 |
| `url` | `https` 주소. 사설망 주소에는 연결하지 않는다 |
| `auth` | `oauth`(동적 등록) 또는 `token`(사용자가 앱에 붙여 넣는다) |
| `clientIdEnv`, `clientSecretEnv` | 동적 등록이 없는 서버만. 값을 담은 환경 변수 **이름** |

```
MCP_SERVERS_FILE=/srv/pickle/mcp-servers.json
CHAT_CLIENT_ID=<값>
CHAT_CLIENT_SECRET=<값>
```

- 파일은 컨테이너의 `node` 계정이 읽을 수 있어야 한다. 비밀값은 파일이 아니라 `.env` 에 둔다.
- 직접 등록하는 OAuth 클라이언트의 리디렉션 URI 는 `https://api.<도메인>/v1/mcp/callback` 이다.
- 목록을 고친 뒤에는 `./start.sh compose restart api worker`. 형식이 틀리면 api 와 워커가 뜨지 않는다.
- 사용자는 「나의 피클」 → 「연결된 앱 및 서비스」에서 연결한다. 비밀 보관의 암호화 키를 만들고 접근을 켜야 한다.
- 읽기 도구(`readOnlyHint`)는 바로 부르고, 쓰기 도구는 매번 허락 카드를 거친다. 바깥 글을 읽은 뒤에는 읽기 도구도 카드가 뜰 수 있다.

#### 알려진 서비스

아래 다섯은 파일에 적지 않고 `.env` 의 값만으로 켠다. 기본은 모두 꺼짐이다. 두 값이 필요한 서비스는 하나만 있으면 줄이 보이지 않고, api·worker 시작 로그에 빠진 환경값의 이름이 남는다. `MCP_SERVERS_FILE` 에 같은 `id` 가 있으면 파일의 것을 쓴다. 실제 서비스에 연결해 확인하지는 않았다.

| 서비스(`id`) | 환경값 | 등록할 곳 |
|---|---|---|
| Notion(`notion`) | `MCP_NOTION=1` | 없음(동적 등록) |
| Slack(`slack`) | `SLACK_MCP_CLIENT_ID`, `SLACK_MCP_CLIENT_SECRET` | Slack 앱 |
| Microsoft 365(`ms365`) | `MS365_MCP_CLIENT_ID`, `MS365_MCP_CLIENT_SECRET` | 조직 테넌트의 Entra 앱과 관리자 동의 |
| GitHub(`github`) | `GITHUB_MCP_CLIENT_ID`, `GITHUB_MCP_CLIENT_SECRET` | GitHub OAuth 앱 |
| X(`x`) | `X_MCP_CLIENT_ID`, `X_MCP_CLIENT_SECRET` | X 개발자 앱(비밀값이 있는 클라이언트) |

각 서비스의 앱에 등록할 콜백 주소는 `https://api.<도메인>/v1/mcp/callback` 이다(`PUBLIC_BASE_URL` 뒤에 `/v1/mcp/callback`).

로그인할 때 아래 권한을 요청한다. 서비스의 앱에도 같은 권한을 넣는다.

| 서비스 | 권한 | 확인한 문서 |
|---|---|---|
| Notion | 없음 | [MCP 클라이언트 만들기](https://developers.notion.com/guides/mcp/build-mcp-client) |
| Slack | 사용자 권한(`scope`): `search:read.public` `search:read.private` `search:read.mpim` `search:read.im` `search:read.files` `search:read.users` `channels:history` `groups:history` `mpim:history` `im:history` `channels:read` `groups:read` `mpim:read` `im:read` `chat:write` `users:read` | [MCP 서버](https://docs.slack.dev/ai/slack-mcp-server/), [OAuth 설치](https://docs.slack.dev/authentication/installing-with-oauth/) |
| Microsoft 365 | 위임 권한 `api://workiq.svc.cloud.microsoft/WorkIQAgent.Ask`(읽기와 쓰기 포함, 관리자 동의), `offline_access` | [권한](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/work-iq/permissions), [클라이언트 등록](https://learn.microsoft.com/en-us/microsoft-365/copilot/extensibility/work-iq/claude) |
| GitHub | `repo` `read:org` `read:user` | [호스트 연동](https://github.com/github/github-mcp-server/blob/main/docs/host-integration.md), [HTTP 서버](https://github.com/github/github-mcp-server/blob/main/docs/streamable-http.md) |
| X | `tweet.read` `tweet.write` `users.read` `offline.access` | [MCP](https://docs.x.com/tools/mcp), [OAuth 2.0 PKCE](https://docs.x.com/resources/fundamentals/authentication/oauth-2-0/authorization-code) |

Slack 의 MCP 서버는 Marketplace 앱이나 조직 내부 앱만 쓸 수 있다.

```
MCP_NOTION=1
GITHUB_MCP_CLIENT_ID=<값>
GITHUB_MCP_CLIENT_SECRET=<값>
```

### 연결 화면의 서비스 목록

JSON 파일에 적은 서비스가 「연결된 앱 및 서비스」에 갈래별로 나온다. 금고와 `CONNECTIONS_ENABLED` 가 켜져 있어야 한다. 예시는 [`services.json`](server/apps/api/dev-catalog/services.json).

```
CONNECT_CATALOG_FILE=/srv/pickle/connect-catalog.json
CONNECT_CATALOG_ICONS_DIR=/srv/pickle/connect-catalog-icons
```

```json
{ "version": 1, "services": [
  { "id": "sample-rail", "category": "travel", "name": "예시철도", "tagline": "기차표 예매", "icon": "sample-rail.png", "provider": "예시철도", "domain": "rail.example.com",
    "intro": "기차표를 찾고 예매하는 일을 맡길 수 있어요.",
    "examples": [
      { "user": "토요일 아침 기차 알아봐 줘", "doing": "시간표를 찾는 중", "answer": "7시와 8시 30분에 자리가 있어요." },
      { "user": "창가 자리로 잡아 줘", "doing": "좌석을 고르는 중", "answer": "8시 30분 창가 자리를 골랐어요." },
      { "user": "예매 내역 보여 줘", "doing": "내역을 읽는 중", "answer": "토요일 8시 30분 한 건이에요." }
    ],
    "abilities": [
      { "title": "시간표 찾기", "say": "내일 저녁 기차 있어?" },
      { "title": "예매하기", "say": "토요일 8시 30분 표 예매해 줘" },
      { "title": "내역 확인", "say": "이번 달 예매 내역 알려 줘" }
    ] }
] }
```

| 칸 | 값 |
|---|---|
| `id` | `[a-z0-9-]` 1~40자, 겹치지 않게 |
| `category` | `travel` `food` `shopping` `finance` `living` `health` `culture` `work` |
| `name`, `tagline` | 한 줄 1~40자 |
| `icon` | 선택. 아이콘 폴더의 파일 이름(`[a-z0-9-]` 1~40자 + `.png`·`.webp`, 64KB 까지) |
| `provider` | 선택. 한 줄 1~40자 |
| `domain` | 선택. `example.com` 꼴의 호스트(`www.`·경로·포트 없이) |
| `hosts` | 선택. 연결한 것과 짝지을 때만 쓰는 호스트 5개까지 |
| `builtin` | 선택. `google` `microsoft` `naver` |
| `intro` | 1~200자 |
| `examples` | 셋. `user` 100자, `doing` 60자, `answer` 300자까지 |
| `abilities` | 셋이나 넷. `title` 40자, `say` 80자까지 |

- 줄의 차례가 보이는 차례다. 300줄, 1MB 까지다.
- 저장한 로그인과 MCP 서버는 호스트가 `domain`·`hosts` 와 같거나 그 하위면 그 줄에 붙고, 기본 연결 계정은 `builtin` 으로 붙는다.
- 파일과 폴더는 컨테이너의 `node` 계정이 읽을 수 있어야 한다. 고친 뒤에는 `./start.sh compose restart api`.
- 틀린 줄은 빠지고 api 로그에 몇째 줄과 칸이 남는다. 파일 전체를 못 읽으면 목록이 없다.

### 파트너 서비스

여행·선물·사업·대리·상담·서명 여섯 종류다. 종류마다 `.env` 의 `PARTNER_<종류>_URL`·`PARTNER_<종류>_KEY`(이름은 `PARTNER_<종류>_NAME`)가 있을 때만 「연결된 앱 및 서비스」에 보인다. 피클은 채팅에서 검색하고, 고른 것을 허락 카드로 확인받아 주문한다. 결제 수단은 어댑터로 보내지 않는다.

어댑터 주소는 `Authorization: Bearer <KEY>` 를 받는 HTTP 서버다. 요청마다 15초 안에 답한다.

| 요청 | 보내는 것 | 답 |
|---|---|---|
| `POST /search` | `{ query }` | `{ items: [{ id, title, price, summary }] }` |
| `POST /quote` | `{ itemId, details }` | `{ item, terms, pay, account? }`. `pay` 는 `account`·`page`, 결제가 없으면 `null` |
| `POST /orders` | `{ itemId, details }`, 머리글 `idempotency-key` | `{ orderId, payUrl? }`. 거절은 4xx |
| `GET /orders?key=` | `idempotency-key` 값 | 주문 또는 404 |
| `GET /orders/{orderId}` | 없음 | `{ status, text }`. `status` 는 `pending`·`done`·`failed` |

업체의 등록 신청은 `/partners/apply` 에서 받고, 관리자가 `/admin` 의 「승인」 칸에서 승인해야 목록에 오른다. `ADMIN_USERS` 가 비면 두 길 모두 닫혀 있다.

### 어댑터 더하기

그림은 `ImageGenerator`, 동영상·음성은 `MediaReader`([`types.ts`](server/packages/core/src/media/types.ts))를 구현한다.

```ts
// server/packages/core/src/media/providers/imageExample.ts
import type { ImageGenerator } from '../types.js';

export const imageExample = (env: NodeJS.ProcessEnv): ImageGenerator | null => {
  const key = env.IMAGE_API_KEY?.trim();
  if (!key) return null;
  return {
    async generate({ prompt }) {
      const res = await fetch('https://image.example.com/v1/images', {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ prompt }),
      });
      if (!res.ok) throw new Error(`image ${res.status}`);
      return { bytes: new Uint8Array(await res.arrayBuffer()), mime: 'image/png' };
    },
  };
};
```

[`media/index.ts`](server/packages/core/src/media/index.ts)에 이름을 더하고 `.env` 에 고른다.

```ts
const IMAGE = { stub: imageStub, example: imageExample }; // 타입 표기는 그대로
```

```
IMAGE_PROVIDER=example
IMAGE_API_KEY=<내 키>
```

동영상·음성도 같다. `read({ stream, mime })` 가 `{ text }` 를 돌려주게 만들고, 같은 파일의 `READER` 에 더한 뒤 `MEDIA_READER_PROVIDER` 와 `MEDIA_READER_API_KEY` 를 넣는다.

## 사용 방법

### 첫 부탁

채팅이 열리면 피클이 「어디까지 알아서 해도 될까요」를 묻는다. 하나를 고른 뒤 적어 본다.

| 해 볼 것 | 적는 말 | 듣는 모델 | 필요한 것 |
|---|---|---|---|
| 인사 | `안녕` | 스텁·실제 | |
| 허락 수준 바꾸기 | `매번 허락받아` | 스텁·실제 | |
| 그림 만들기 | `고양이 그림 만들어 줘`(지금은 어느 모델이든 단색 그림) | 스텁·실제 | 작업 컴퓨터 |
| 주문(테스트용 쇼핑몰) | `머그컵 2개 주문해 줘` | 스텁 | 작업 컴퓨터 |
| 로그인 부탁(테스트용 쇼핑몰) | `로그인해 줘`, `인증 앱 계정으로 로그인해 줘`, `문자 계정으로 로그인해 줘` | 스텁 | 작업 컴퓨터 |
| 직접 조작 | `가짜 캡차 열어` → 직접 풀고 「다 했어요」 | 스텁 | 작업 컴퓨터 |
| 문서 만들기 | `문서 시험 docx 만들어 줘`(docx 자리에 xlsx·pptx·pdf) | 스텁 | 작업 컴퓨터 |
| 문서 만들기 | `회의 안건 워드로 만들어 줘` | 실제 | 작업 컴퓨터 |
| 조사해서 문서로 | `주말에 갈 만한 실내 전시 3곳 조사해서 문서로 정리해 줘` | 실제 | 작업 컴퓨터 |

「실제」는 API 키·구독 토큰·로컬 모델이다. 스텁이 알아듣는 말 전체는 [docs/dev-llm.md](docs/dev-llm.md).

### 테스트용 쇼핑몰 로그인

가짜 값이고 [스텁](#스텁stub-모델)과 함께 뜨는 쇼핑몰에서만 쓴다. 로그인 카드에 넣는다.

| 아이디 | 적는 말 | 비밀번호 | 2단계 인증 번호 |
|---|---|---|---|
| `shopper@example.test` | `로그인해 줘` | `fake-password-not-real` | 없음 |
| `totp@example.test` | `인증 앱 계정으로 로그인해 줘` | `fake-password-not-real` | 인증 앱에 키 `PICKLEFAKETOTPSECRET` 을 등록해 본다 |
| `sms@example.test` | `문자 계정으로 로그인해 줘` | `fake-password-not-real` | 아래 명령(문자는 보내지 않는다) |

```sh
./start.sh compose exec devshop node -e 'fetch(`http://${process.env.DEV_SHOP_HOST}:8091/__code`).then(r=>r.text()).then(console.log)'
```

### 허락 카드와 자율 수준

되돌리기 힘든 일 앞에서 피클은 카드를 띄우고 멈춘다. 버튼을 누르거나 채팅으로 답한다. 묻는 수준은 「나의 피클」 → 「권한 설정」에서 고른다.

| 수준 | 묻는 때 |
|---|---|
| 매번 허락 받기 | 사이트를 바꾸거나 무언가 보내기 전마다. 조회·검색·읽기·문서 정리·예약은 묻지 않는다 |
| 되돌리기 힘든 일만 허락 받기 | 주문·결제·전송·삭제 전 |
| 필요할 때만 허락 받기 | 곤란해질 수 있다고 피클이 판단할 때 |

쳐 볼 말: `앞으로 주문 전에는 꼭 물어봐`

### 내 PC

윈도우 PC 에 작은 프로그램과 크롬 확장을 설치하면 그 PC 에서 일을 시킬 수 있다. 설치는 [docs/pc-install.md](docs/pc-install.md).

쳐 볼 말(백틱까지 그대로): ``PC 에서 `Get-Date` 실행해``

### 그 밖의 부탁

| 기능 | 예시 말 | 명세 |
|---|---|---|
| 예약 | `매일 아침 9시에 오늘 날씨 알려 줘` | [06](docs/spec/06-proactive.md) |
| 피클끼리 부탁 | `민트한테 토요일 저녁에 시간 되는지 물어봐` (「민트」는 연락처의 별명) | [05](docs/spec/05-pickle-talk.md) |
| 통화·연습 전화 | `확인 치과에 내일 저녁 7시 진료 되는지 연습 전화해 줘`. 통화는 입력칸이 비어 있을 때 보이는 통화 버튼을 누른다 | [07](docs/spec/07-calls.md) |
| 자동화 | `면접 내용의 메일이 오면 바로 알려 줘`, `https://shop.example.com/p 값이 50,000원 아래로 내려가면 알려 줘` | [11](docs/spec/11-automations.md) |
| PC 프로그램 다루기 | `메모장에 회의 메모 적어 줘` | [10](docs/spec/10-computer-use.md) |

### 화면에서 하는 것

| 할 일 | 위치 |
|---|---|
| 답장, 이 말부터 지우기 | 말풍선을 길게 누른다. 지우기는 내 말에만 있다 |
| 추가 대화, 검색 | 채팅 상단의 메뉴 버튼 |
| 문서 만들기(워드·엑셀·PPT·PDF) | 보관함의 + |
| 채팅으로 대화 지우기 | 「점심 얘기부터 대화 지워 줘」(API 키나 로컬 모델). 확인 카드가 뜬다 |
| 앱 잠금, 화면 가리기 | 「나의 피클」 → 「보안」 |
| 피클 모습 바꾸기 | 채팅 위쪽의 피클 → 프로필. 「모습 파란 동그라미로 바꿔 줘」처럼 말해도 된다 |
| 홈 화면 위젯 | 안드로이드는 「나의 피클」 → 「홈 화면 위젯」, 아이폰은 홈 화면의 위젯 추가 |
| 목소리 미리 듣기 | 피클 프로필의 목소리 목록에서 재생 버튼 |
| 앱마다의 공개 범위, MCP 연결 | 「나의 피클」 → 「연결된 앱 및 서비스」 |

## 포트폴리오로 낼 때

- 원본 저장소 링크와 [`LICENSE`](LICENSE)(MIT)의 저작권 표시를 남긴다.
- 내가 만든 것과 고친 것을 README 에 따로 적는다. 커밋 기록으로도 보이게 한다.
- 공개하기 전에 `.env`, 키 파일, `google-services.json` 이 커밋에 없는지 확인한다. 한 번 올라간 키는 폐기하고 새로 만든다.
- 모델 제공자 콘솔에서 사용 한도를 정한다. 서버를 공개해 둔 동안의 요금은 내가 낸다.

## 주의

- 학습용으로 따라 만든 것이다. 원래 서비스와 그 회사와는 관계가 없다.
- 가입에는 초대 코드가 필요하다. `PASSWORD_SIGNUP_INVITE=off` 는 누구나 가입하게 하니 켜지 않는다.
- **실제 비밀번호·카드 번호로 테스트하지 않는다.** 지어낸 값을 쓴다.
- 대화, PC 에서 읽은 파일과 화면, 연결한 메일·일정·MCP 서버와 지켜보는 페이지에서 읽은 내용은 고른 모델 제공자에게 전달될 수 있다.
- 서버 컨테이너 가운데 `launcher` 는 Docker 를 조종할 수 있고, `start.sh` 는 서버의 방화벽 규칙을 바꾼다. 이 서버에 다른 것을 함께 두지 않는 것이 안전하다.

## 코드 읽는 순서

1. [`docker-compose.prod.yml`](docker-compose.prod.yml)과 [`start.sh`](start.sh): 무엇이 함께 실행되고 어떻게 배포하는지
2. `server/apps/api`: 앱의 메시지가 들어오는 곳
3. 대화 차례(`server/packages/core/src/chat/turn.ts`)에서 작업(`server/apps/worker/src/run/task.ts`)으로. 작업 그래프는 `run/graph/`, 단계마다 하는 일은 `run/loop/`
4. `server/packages/agent`: 모델에게 주는 지시와 도구
5. `android/app`: 화면
6. `pc/agent`: PC 에서의 판정과 실행

명세는 만든 순서대로다.

| 번호 | 다루는 것 |
|---|---|
| [01](docs/spec/01-first-slice.md) | 가입부터 채팅, 작업 카드, 결과 문서까지 |
| [02](docs/spec/02-autonomy.md) | 자율 수준과 허락 카드 |
| [03](docs/spec/03-vault.md) | 비밀 보관 |
| [04](docs/spec/04-live-view.md) | 브라우저 직접 조작 |
| [05](docs/spec/05-pickle-talk.md) | 피클끼리 대화 |
| [06](docs/spec/06-proactive.md) | 연결, 예약, 브리핑, 둘러보기 |
| [07](docs/spec/07-calls.md) | 통화와 전화 대행(연습) |
| [08](docs/spec/08-my-pc.md) | 내 윈도우 PC |
| [09](docs/spec/09-login.md) | 로그인 방식 고르기 |
| [10](docs/spec/10-computer-use.md) | 화면을 보고 PC 프로그램 다루기 |
| [11](docs/spec/11-automations.md) | 새 메일·일정·웹 페이지·주기로 도는 자동화 |
| [12](docs/spec/12-task-engine.md) | 작업 엔진(LangGraph) |
| [13](docs/spec/13-multiplatform.md) | 안드로이드·아이폰 공용 앱 |
| [14](docs/spec/14-real-phone.md) | 실제 전화 |
| [15](docs/spec/15-attach-dictation-phonebook.md) | 첨부, 받아쓰기, 주소록 |
| [16](docs/spec/16-basics.md) | 검색, 작업 내역, 계정, 공개 범위, 연락처, 화면·언어·알림 |
| [17](docs/spec/17-phone-identity.md) | 번호 인증 |
| [18](docs/spec/18-remaining.md) | 문서 만들기, 답장, 앱 잠금, MCP, 어댑터 |
| [19](docs/spec/19-look-widget.md) | 피클 모습, 홈 화면 위젯, MCP 서버 직접 추가 |
| [20](docs/spec/20-login-card-progress.md) | 로그인 카드, 작업 진행 알림 |
| [21](docs/spec/21-match-original.md) | 사용량 한도, 피클끼리 답 전하기, 친구 요청, 메일 보내기, 아침 브리핑, 비밀 정보, 받아쓰기, 문서 고치기, 네이버 설정 맡기기, 아이폰 푸시 |
| [24](docs/spec/24-admin.md) | 관리자 화면: 문제 신고, 사용자, 승인, 번호 차단, 한도 |

수정하고 테스트하려면 [개발 문서](docs/development.md).

## 라이선스

[MIT](LICENSE). 포함된 서드파티 코드는 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
