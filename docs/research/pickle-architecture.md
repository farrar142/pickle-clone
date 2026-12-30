# 피클(Pickle, Inc.) 기술 구조 조사

조사일 2026-12-21. 대상: 앱 「피클: 나만의 AI 에이전트」(Android `com.pickle.client` 1.1.29, iOS), pickle.com.
화면 관찰은 `captures/phone/feature-map.md`.

표기: **확인됨**(1차 출처 또는 앱 파일에서 직접 본 것) / **추정**(근거를 적은 해석) / **모름**.
출처는 맨 끝 「출처」 번호 `[n]`.

## 0. 핵심 결론

1. **전화는 피클 회사가 가진 번호로, 서버에서 건다.** 사용자의 번호·SIM 이 아니다. 회선은 Telnyx(해외 번호)와 주식회사 플로버(한국 번호)다. 앱에는 `CALL_PHONE` 권한이 없다. 한국에서 받는 쪽에는 `02` 번호로 뜬다. 음성 파이프라인(STT·TTS·LLM·전송)은 앱의 「음성 대화」와 같은 공급사 묶음이다.
2. **「저만의 컴퓨터」의 브라우저는 Kernel(onkernel.com) 클라우드 브라우저다.** 앱이 지역별(kr·jp·sg·hk·tr) 브라우저 세션 호스트에 직접 붙는다. `/workspace` 파일 시스템의 실체(샌드박스 제품)는 공개 자료에 없다.
3. **서버는 미국 서부 AWS**(us-west-2). 자격증명은 AWS Nitro Enclave(공개 소스 `credential-enclave`)에, 사용 기록은 S3 Object Lock 에 둔다.
4. **LLM 은 여러 공급사를 섞어 쓴다**: Google·OpenAI·Anthropic·xAI, 호스팅은 Azure·Baseten·Cerebras·CoreWeave·Fireworks·OpenRouter. 작업별 배분은 모른다.
5. **앱은 네이티브 Kotlin(Flutter·React Native 아님)**. 로그인은 Stytch, 음성은 LiveKit, 푸시는 FCM. 서버 주도 UI 인터프리터와 QuickJS 가 들어 있다. 분석·크래시 SDK(Sentry·Amplitude 등)는 앱에 없다.

## 1. 전화 기능 (대표 우선순위 1)

| 항목 | 상태 | 내용·근거 |
|---|---|---|
| 누구 번호로 거나 | **확인됨** | 처리방침: 「피클은 회사의 전화번호로 전화를 걸고, 통화를 시작할 때 자신이 AI 비서임을 밝히도록 설계」[1]. 앱 문구 「전화도 제 번호로 대신 걸어서」(캡처 04)의 「제」는 피클 자신이다. 사용자 번호가 아니다. |
| 앱이 직접 거나 | **확인됨(부정)** | 매니페스트에 `CALL_PHONE`·`READ_PHONE_STATE` 없음(APK). 발신은 서버. |
| 통신 회선 | **확인됨** | 수탁사 표: Telnyx LLC 「피클이 거는 전화의 회선」, 주식회사 플로버(대한민국) 「한국 번호로 거는 전화의 회선, 회사 대표번호 음성 사서함」[1]. |
| 번호 체계 | 일부 확인 | 한국 수신자에게는 `02`로 시작하는 번호가 보임(직접 수신한 후기)[3], 일본은 `050` 보도[5]. 한국 번호는 플로버 쪽 회선이라는 점은 **추정**(수탁사 표의 「한국 번호」 문구). |
| 사용자별 고유 번호인가 | **모름** | 「회사의 전화번호」라고만 적혀 있다. 공용 풀인지 사용자별 배정인지 공개 자료에 없다. 한 번호로 발신하는지도 모른다. |
| 음성 파이프라인 | **확인됨(공급사)** / **추정(연결)** | 실시간 전송 LiveKit, 음성→글 Soniox·Deepgram, 글→음성 ElevenLabs·xAI, 잡음 제거 Krisp·ai-coustics[1]. 상대방 말은 글로 변환돼 처리되고 오디오는 보관하지 않으며 글 기록만 작업 기록에 남는다[1]. 발신 통화에서 LiveKit 이 회선(SIP)을 Telnyx 로 잇는지는 공개 자료에 없다. 같은 공급사 목록이 통화·음성 입력 양쪽에 걸려 있어 같은 묶음일 것이라는 것은 **추정**. |
| 목소리 설정과의 관계 | **확인됨** | 사용자가 앱에서 고른 목소리로 전화가 온다(후기 직접 확인)[3]. |
| 앱의 「음성 대화」와 같은 기술인가 | **확인됨(앱 측)** / **추정(통합)** | 앱 쪽은 LiveKit WebRTC(`liblkjingle_peerconnection_so.so`, `io.livekit`, 환경 설정의 `pickle-…livekit.cloud`)와 통화 서비스(`CallForegroundService`, `MANAGE_OWN_CALLS`, `androidx.core.telecom`)로 구현(APK). 앱은 Soniox 실시간 STT 호스트(`stt-rt.soniox.com`)도 직접 허용한다(APK 환경 문서). 외부 전화가 같은 에이전트 런타임을 쓰는 것은 **추정**. |
| 발신 승인 | **확인됨(후기)** | 전화 전 「지금 전화」 선택 흐름이 있다고 보도[4]. 반면 후기에서 확인 없이 두 곳에 건 사례[3], 일본에서 지시 없이 호텔에 건 사건 보도[4][5]. 이후 승인 강화 약속은 2차 출처만 있다(**추정/미검증**). |
| 통신사 반응 | **확인됨(보도)** | 이통3사·네이버가 AI 대리 상담을 제한. 발신번호 차단이 아니라 대리인 지위·본인 확인 문제[7]. |

## 2. 에이전트가 상주하는 곳 (우선순위 2)

| 항목 | 상태 | 내용·근거 |
|---|---|---|
| 「자기 컴퓨터」 | **확인됨(문구)** | 처리방침 「자기 컴퓨터로 이용자를 위한 일을 하며」, 「피클이 자기 웹 브라우저…를 써서」[1]. |
| 브라우저 | **확인됨** | 수탁사 Kernel(onkernel.com) 「피클이 웹사이트에서 일할 때 쓰는 클라우드 브라우저」, 값이 「회사 worker 프로세스 → Kernel 이 호스팅하는 원격 브라우저」로 전달됨[1][2]. 앱은 `*.{kr,jp,sg,hk,tr}-prod.browser-session.picklemem.com`과 `*.kernel.sh:8443`, `*.onkernel.com:8443` 호스트를 허용 목록에 둔다(APK 환경 문서). 대화창의 원격 화면은 이 세션을 보여 주는 것으로 **추정**. |
| Kernel 기술 | **확인됨** | Chrome 을 Unikraft 유니커널에서 격리 실행, 일시정지 후 재개 지원, 오픈소스 `kernel-images`[8]. |
| 자동화 방식 | **확인됨(후기)** / **추정** | 사이트에 접속해 클릭·입력하는 화면 조작, 보안문자·QR·간편인증은 사용자가 처리[3]. 비밀번호는 전용 도구가 모델을 거치지 않고 필드에 입력하며 화면·스크린샷에서 가려진다[2]. 클릭 기법(DOM 대 시각)은 **모름**. |
| `/workspace` 파일 시스템 | **모름** | 캡처에는 `/workspace/…md` 경로만 있다. 파일을 만드는 샌드박스가 Kernel 인지, 별도 컨테이너·VM(E2B·Modal·Firecracker 류)인지 공개 자료에 없다. 수탁사 표에 코드 실행 전용 샌드박스 공급사가 따로 없다. Kernel 이 코드 샌드박스 제품(App Platform)도 가진다는 점[8]을 근거로 Kernel 이거나 AWS 위 자체 구성일 것이라는 것은 **추정**. |
| 사용자별 격리 | **추정** | 「Isolation」 문서 취지와 「저만의 컴퓨터」 문구로 보아 사용자(또는 작업)별 세션. 수명·재사용 정책은 **모름**. 쿠키 같은 로그인 상태는 브라우저에 남을 수 있고 엔클레이브 위임 기간과 별개라고 명시[2]. |
| 상태·기억 | **확인됨** | 대화, 기억 파일·일기, 긴 대화 요약, 기억 검색 색인, 작업 기록(단계·방문 페이지·결과)을 서버에 보관[1]. 저장소는 AWS 미국 서부, 대화·기억은 AWS 관리 키로 암호화(사용자 키 아님), 직원은 내부 도구로 열람 가능(열람 기록·카드 마스킹)[2]. DB 백업 7일, 계정 삭제 시 진단 기록 30일·아카이브 90일[2]. |
| 작업 카드 | **확인됨(앱 측)** | 진행 상황 알림 수신기(`TaskProgressDismissReceiver`)와 `POST_PROMOTED_NOTIFICATIONS`(진행형 알림) 권한(APK). |

## 3. 능동형 (우선순위 3)

| 항목 | 상태 | 내용·근거 |
|---|---|---|
| 푸시 | **확인됨** | FCM(`FirebaseMessagingService` → `PickleMessagingService`)과 Firebase App Check(Play Integrity)(APK). 처리방침도 푸시 토큰을 Apple·Google 에 위탁[1]. |
| 예약·정시 작업 | **확인됨(후기)** | 「매일 오전 9시」 같은 정시 작업이 등록된다[3]. 사용량은 「채팅·작업·보이스 통화·백그라운드 작업·예약 작업」에 크레딧을 쓴다[4]. |
| 스케줄러 구현 | **모름** | 서버 큐·크론·워크플로 엔진 중 무엇인지 공개 자료에 없다. 앱 쪽 단서는 `SET_ALARM`(알람 설정), 위젯 2종, `AssistantVoiceInteractionService`(기본 비서 앱 등록)뿐이다(APK). |
| 「안부 메시지와 아침 준비」 | **추정** | 서버 스케줄러가 작업을 실행하고 FCM 으로 알리는 구조. 앱에 별도 로컬 스케줄러 라이브러리는 없다(APK 패키지 목록). |
| 피클끼리 대화 | **확인됨(동작)** | Privacy 문서: 상대에게 말하는 피클을 「클론」이라 부르며, 같은 기억을 쓰되 도구는 읽기·대화만(예약·결제·파일 변경 불가), 서버가 공유되지 않은 연결 조회를 거부, 규칙이 바뀌면 보내려던 답을 멈추고 재검토[2]. 대화는 양쪽 사람에게 보인다. 이 제한은 서버 코드이며 비공개다[2]. |
| 전달 프로토콜 | **모름** | 피클끼리 메시지 형식·전달 방식은 공개 자료에 없다. 일반 에이전트 프로토콜(A2A·MCP 등)을 쓰는지도 모른다. `mcp.pickle.com` 도메인이 인증서 로그에 있으나(§4) 용도는 모름. |
| 공개 범위 필터 | **확인됨(원리)** | 공개 범위 설정은 「말해도 되는 상한」이고, 그 안에서 모델이 상대·목적에 맞게 문장을 고른다. 모델이 규칙을 해석하므로 실수 가능성을 문서가 인정한다[2]. 캡처 관찰(개인 정보를 스스로 빼고 전함)과 일치. |

## 4. 그 밖의 기술 (우선순위 4)

### 4.1 LLM

- **확인됨**: 제공자 Google·OpenAI·Anthropic·xAI, 호스팅 기반 제공자 Microsoft Azure·Baseten·Cerebras·CoreWeave·Fireworks AI·LiveKit·OpenRouter[1]. 일부 모델은 회사 서버에서 직접 운영한다[1].
- **확인됨**: 개선 학습은 「피클 개선에 함께하기」를 켠 경우에만, 회사 서버에서, 제공자에 학습용으로 보내지 않음[1]. 디버깅 스냅샷(AI 호출 입출력)은 켰을 때 30일[1].
- **모름**: 어떤 모델이 어떤 기능(채팅·브라우징·전화·심사)에 쓰이는지. 이미지 생성은 fal[1].
- 단서: 공식 GitHub 에 τ-bench 포크(`pickle-com/tau2-bench`)가 있어 도구 사용 에이전트를 벤치마크로 평가했을 가능성(**추정**, 공개 저장소 목록).

### 4.2 앱 스택 (APK 정적 분석)

분석 대상: `base.apk`(62MB), `split_config.arm64_v8a.apk`, 버전 1.1.29(508535), minSdk 32, targetSdk 36. 디컴파일 코드는 옮기지 않고 목록과 근거만 둔다.

| 구분 | 내용 | 근거(파일에서 본 것) |
|---|---|---|
| 언어·UI | 네이티브 Kotlin/Android. Flutter·React Native·Unity 런타임 없음 | `lib/arm64-v8a`에 `libflutter`·`libhermes`·`libunity` 없음. `kotlin`·`kotlinx.serialization`·`kotlinx.coroutines` 패키지. Compose 는 지도·Stytch UI 정도(약 17KB) |
| 앱 코드 구조 | `com.pickle.client.{app, platform(audio·location·media·push·widget·assistant·secureui), protocol(account·session·chat·wire), storage, interpreter(bundle·binding·expression·vocabulary), secure, mirror, protectedscreen}` | `apkanalyzer dex packages` |
| 서버 주도 UI | `interpreter` 계층과 QuickJS(`libquickjs.so`, `com.dokar.quickjs`)가 있어, 서버가 내려 주는 번들·스크립트를 앱이 해석하는 구조로 **추정**. Privacy 문서의 「앱이 실행하는 보안 프로그램은 우리 서버에서 내려받는다」[2]와 맞는다 | 패키지 이름과 네이티브 lib |
| 아티팩트 렌더링 | `assets/pickle/html-artifact/{host,policy,widget-bridge…}.js`. 만든 문서·미니앱을 격리된 웹뷰에서 렌더 | 에셋 목록. 호스트 문자열 `artifact-host.invalid` |
| 음성·통화 | LiveKit WebRTC(`liblkjingle_peerconnection_so.so`, `io.livekit` 48KB), 통화 포그라운드 서비스, `androidx.core.telecom` | 네이티브 lib, 패키지, 매니페스트 |
| 로컬 저장 | SQLCipher(`libsqlcipher.so`, `net.zetetic`), DataStore | 네이티브 lib |
| 로그인·인증 | Stytch SDK(consumer·b2b·ui, `libdfp.so`와 `assets/dfp.html`의 Stytch 기기 지문), Google 로그인(Credential Manager, 패스키), 카카오 SDK, LINE 로그인 SDK. 로그인 방식이 Apple·Google·카카오·휴대폰 번호라는 처리방침[1]과 일치. LINE 은 처리방침 목록에 없어 **추정**(일본 대응) | 패키지 `com.stytch`·`com.kakao`·`com.linecorp`, 스킴 `kakao…`·`lineauth`·`com.pickle.client.auth` |
| 푸시·무결성 | Firebase Messaging, App Check(Play Integrity), ML Kit 바코드(QR 로그인 지원으로 **추정**) | 매니페스트 |
| 결제 | Google Play Billing(`com.android.billingclient`). 처리방침: 구독은 Apple/Google 이 처리, 회사는 카드 번호를 안 받음[1]. 에이전트의 대리 결제는 Stripe Link 일회용 카드[2] | 패키지, 매니페스트 |
| 지도 | Google Maps SDK·Compose 지도. 서버 쪽 조회는 Google·카카오맵·TMAP | 매니페스트, 처리방침[1] |
| 네트워크 | OkHttp, 인증서 고정(환경 문서에 고정 CA 공개키 해시 5개, 서명된 문서 `ttl 300초`) | 에셋 `environment/document.json`(구조만 확인) |
| 설정 배포 | 앱이 `https://pickle.com/api/backend-endpoints`에서 백엔드 목록을 받아 올 가능성. 이 주소에는 요청을 보내지 않았다 | dex 문자열 |
| 포함하지 않은 것 | 분석·크래시 SDK(Sentry·Amplitude·Mixpanel·Datadog 등) 패키지는 없다. 문자열에만 나오는 `amplitude`·`datadog`는 다른 라이브러리(애니메이션 변수·Chromium 이벤트 로그 설정)의 잔재로 보인다 | 패키지 목록과 문자열 |
| 권한 | 인터넷, 마이크, 카메라, 알림(진행형 포함), 위치(정밀·대략), 연락처 읽기, 알람 설정, 캘린더 읽기·쓰기, 사진·동영상, 포그라운드 서비스(마이크·통화), 자체 통화 관리, 생체인증, 화면 캡처 감지, 오버레이 숨김, 블루투스 | `aapt2 dump badging` |
| 딥링크 | `pickle://`, `https://pickle.com`(`/m/`·`/u/` 경로), `sms:`, 카카오·LINE 인증 스킴, 개발용 Vercel 호스트 2개(`interactive-character-{alpha,five}`) | 매니페스트 intent-filter |
| 구성요소 | 위젯 2종, 비서 앱 서비스(`AssistantVoiceInteractionService`·`AssistantRecognitionService`·`AssistantSessionService`), 파일 제공자, 홈 화면 위젯 | 매니페스트 |
| 코드명 | 내부 이름 「character」. 호스트가 `character-api-prod.picklemem.com`·`character-avatars-*.picklemem.com`, 로그 버킷이 `character-credential-log-*` | 에셋 환경 문서, 공개 저장소 README |

매니페스트와 에셋에 지도·카카오 앱 키 등이 들어 있으나 문서에 옮기지 않았다.

### 4.3 백엔드·도메인

- **확인됨**: 서버는 미국 서부 AWS[1]. pickle.com 은 Vercel[1], CDN 은 CloudFront(환경 문서 `d3h202…cloudfront.net`)이다.
- **확인됨**: API 출처 `character-api-{alpha,dev,prod}.picklemem.com`(앱 환경 문서). 환경은 alpha·dev·prod.
- 인증서 투명성 로그(crt.sh)에 보이는 `pickle.com` 하위: `api`, `app`, `askceo`, `builder`, `cdn`, `mcp`, `pay`, `shop`, `www`(`www.pay`). `picklemem.com` 하위: `character-avatars-{alpha,dev,prod}`와 와일드카드. 각 용도는 이름만 근거라 **추정**(예: `builder`=미니앱 만들기, `pay`=결제 페이지). `mcp.pickle.com` 용도는 **모름**. 해당 주소에는 요청하지 않았다.
- **확인됨(앱 환경 문서)**: 브라우저 세션 지역 kr·jp·sg·hk·tr(prod), alpha 에는 kr·jp만. 지원 언어(한·일·튀르키예·중문·영)와 YC 소개 「Asia 용 개인 에이전트 네트워크」[6]와 맞는다.
- 직원 3명이 실행 프레임워크·보안·인프라를 맡는다는 보도, 전체 6명(YC)·13명(제3자 집계)[4][6].

### 4.4 자격증명·암호화 (Privacy 문서 요약)

```mermaid
flowchart LR
  subgraph 기기
    K[마스터 키\n기기 보안 저장소\n서버로 안 보냄]
  end
  subgraph AWS_us-west-2
    S[(암호문 저장\n사용자 키 파생 키로 암호화)]
    E[Credential Enclave\nNitro Enclave\n디스크 없음]
    L[(사용 기록\nS3 Object Lock 365일)]
    W[worker·브라우징 시스템]
  end
  B[Kernel 원격 브라우저]
  P[Google 등 제공자]
  K -- 파생 키 위임 최대 30일\n증명 검증 후 --> E
  S --> E
  E -- 사용 전에 기록 --> L
  E -- OAuth 토큰으로 호출\n응답만 반환 --> P
  E -- 비밀번호 한 필드 평문 --> W --> B
```

- **확인됨**: 마스터 키는 기기에서 만들고 서버로 보내지 않는다(iOS는 iCloud 키체인, Android는 기기 보안 저장소). 파생 키를 엔클레이브에 30일 이하로 위임하고, 앱이 엔클레이브의 증명(PCR 측정값)을 먼저 검증한다[1][2][9].
- **확인됨**: OAuth 토큰은 제공자가 엔클레이브에 직접 발급하고, 토큰을 돌려주는 기능이 없다. 지원 제공자는 Google·Microsoft·Slack·Notion·GitHub·X 등[1][9]. 사용 기록은 S3 Object Lock(compliance, 365일), 버킷은 us-west-2[9].
- **한계(문서 스스로 인정)**: 웹 로그인용 비밀번호·카드는 입력 순간 worker·Kernel 브라우저가 평문으로 받는다. 모델에는 가려진다고 하나 그 부분의 코드는 비공개다. 가져온 콘텐츠(메일 본문 등)는 일반 대화와 같이 서버 키로 보관되고 모델 공급사에 전달된다. 앱 바이너리는 아직 오픈소스가 아니다[2][9][3].
- 결제: 앱 구독은 Google/Apple. 에이전트의 구매는 Stripe Link 일회용 카드(가맹점·금액 한정)[2]. 은행·카드 계정 연결은 Plaid[1].
- **확인됨(앱 측)**: `assets/operator-signing/public-keys.json`에 운영 서명 공개키 2개. 서명된 환경 문서 검증용으로 **추정**.
- 간편인증(PASS·토스·카카오) 대행 방식: 에이전트가 정부24 등에서 인증 단계에 이르면 사용자에게 인증을 요청하고 사용자가 폰에서 직접 완료한 뒤 이어간다[3][4]. 인증서를 피클이 보관하지는 않는다. 앱이 사용자 기기에서 인증을 대신 수행하는지는 **모름**(APK에서 확인할 문자열 없음, 서버·브라우저에서 처리하는 것으로 보임).

### 4.5 회사

- Pickle, Inc.(델라웨어, 샌프란시스코), 2024년 9월 설립, YC W25. 공동창업자 Daniel Park(보도상 박채근, CEO), Sanio Jung, Emmett Kim, Hojin Yu[6]. 처음엔 화상회의용 AI 아바타·클론이었고 이후 개인 에이전트로 전환[4][10].
- 시드 약 60억 원(2025-06): Bass Ventures 주도, Rebel Fund, Pioneer Fund, 엔젤 Kulveer Taggar·Nate Matherson. 이전에 YC·NFX·Krew Capital[10].
- 한국 iOS 초대제 베타 2026-10-14, 한 달여 만에 월 40만 사용자(회사 서면 답변)[10]. Play 스토어 100만+ 다운로드, 평점 4.9, 인앱 구매. 데이터 안전 항목은 「제3자와 공유 없음」, 수집은 구매 내역(선택) 등으로 선언[11]. 처리방침의 수탁사 목록과 맞지 않는 면이 있다(Play 선언은 형식상 「공유」의 정의에 따름, **추정**).
- 프롬프트 인젝션 시도가 2026-11-08~12 사이 500건 넘게 있었다는 대표 발언 보도[4]. 카카오톡 연동은 로그아웃 문제로 일시 중단[4].

## 5. 추정 구조도

```mermaid
flowchart TB
  subgraph 기기
    APP[Android/iOS 네이티브 앱\nKotlin·QuickJS 보안 프로그램·SQLCipher]
  end
  subgraph AWS_us-west-2[AWS us-west-2 · 확인됨]
    API[character-api\n에이전트 런타임·기억·작업 기록\n세부 모름]
    ENC[Credential Enclave]
    LOG[(Object Lock 로그)]
  end
  LK[LiveKit Cloud\n실시간 오디오]
  STT[Soniox·Deepgram]
  TTS[ElevenLabs·xAI]
  LLM[Google·OpenAI·Anthropic·xAI\n+ Azure·Baseten·Cerebras·CoreWeave·Fireworks·OpenRouter]
  KB[Kernel 클라우드 브라우저\nkr·jp·sg·hk·tr 세션]
  TEL[Telnyx · 플로버\n회사 번호 발신]
  PSTN((상대방 전화))
  FCM[FCM 푸시]
  APP <-->|HTTPS| API
  APP <-->|WebRTC 음성 대화| LK
  APP -->|실시간 STT| STT
  LK --- API
  API --> LLM
  API --> STT
  API --> TTS
  API -->|브라우저 작업 원격 화면| KB
  API --> ENC --> LOG
  API -.추정.-> TEL --> PSTN
  API --> FCM --> APP
```

실선은 공개 자료나 앱 파일로 확인한 연결, 점선은 추정이다. `API` 안쪽(스케줄러·샌드박스·피클끼리 중계)은 확인하지 못했다.

## 6. 공개 자료로 못 푼 것

| 못 푼 것 | 풀려면 |
|---|---|
| 전화 번호 풀(사용자별인지 공용인지, 번호 수) | 서비스 계정으로 통화를 직접 받아 보는 실측, 또는 통신사 번호 공시 조회. 사용자 계정 필요하므로 대표 결정 |
| 발신 통화의 연결 경로(LiveKit SIP 여부) | 통화 중 트래픽 관찰, 또는 LiveKit·Telnyx 쪽 공개 사례 문서 대조 |
| `/workspace` 샌드박스 제품(Kernel 인지 별도 VM·컨테이너인지)과 수명 | 에이전트에게 작업을 시켜 환경 정보 출력물 관찰(서비스 이용 범위 내), 서버 응답 헤더·IP 대역 분석은 트래픽 관찰 필요 |
| 스케줄러·예약 작업 구현 | 서버 쪽 정보라 공개 불가. 앱↔서버 통신 관찰로 폴링·푸시 패턴 확인 |
| 피클끼리 대화 프로토콜·전달 방식 | 앱 `protocol` 패키지의 메시지 정의를 정적 분석(디컴파일 범위 확대), 또는 트래픽 관찰 |
| 작업별 LLM 배분 | 트래픽·서버 응답에서는 안 보일 가능성이 높다. 직접 질문 응답의 신뢰도는 낮다 |
| `interpreter` 번들의 서버 주도 UI 형식과 QuickJS 용도 | 앱 `interpreter`·`secure` 패키지 정적 분석, 내려받는 보안 프로그램 관찰 |
| 간편인증을 앱이 대신하는지 | 인증 흐름 트래픽 관찰, 앱 `app.auth` 패키지 분석 |
| `mcp`·`builder`·`askceo` 하위 도메인의 용도 | 해당 도메인 공개 페이지 확인(요청 필요하므로 범위 결정 필요) |
| Android 앱의 키 관리가 iOS 와 같은지 | Android 키스토어 사용부 정적 분석 |
| Play 데이터 안전 선언과 처리방침 차이 | 스토어 선언 변경 이력 비교 |
| 일본 호텔 사건과 「전화 전 승인」 약속 | 1차 보도(게임뷰·일본 매체)와 대표 발언 원문 확인. 현재는 2차 출처뿐 |

## 7. 조사 범위와 방법

- 공개 자료: pickle.com 정적 번들(개인정보처리방침 한·영·일, Privacy 안내 글), YC 회사 페이지, GitHub `pickle-com`, crt.sh, Play 스토어 페이지, 언론·블로그.
- APK 정적 분석(대표 허락 2026-12-21): `aapt2`·`apkanalyzer`로 매니페스트, dex 패키지 목록, 네이티브 lib, 에셋, 문자열 도메인을 읽었다. 디컴파일하지 않았고 트래픽을 보지 않았으며 서비스에 요청을 보내지 않았다(정적 파일 다운로드와 공개 웹 페이지 열람 제외).
- 분석 작업물과 APK 사본은 TEMP 아래 작업 폴더에 두었고 끝난 뒤 지웠다.
- 대표의 폰·계정은 건드리지 않았다.
- 조사 중 한계: 처리방침은 iOS·3D 월드를 전제한 부분이 많아(`3D 세계`, iCloud) Android·한국 버전과 완전히 같지는 않을 수 있다. 최신 개정일은 2026-12-19이고 앱 번들에는 10-27~12-19 개정본이 모두 들어 있다.

## 출처

1. 피클 개인정보 처리방침(한국어, 번들 `privacy-policy-8eJ0Aep3.js`), 영어본도 같은 번들 — https://pickle.com/privacy-policy (5절 수탁·국외이전, 6절 AI 제공자, 7절 보안)
2. Pickle Team, "How your Pickle protects your privacy", 2026-10-01 — https://pickle.com/privacy
3. BrainDetox, 「피클 AI 비서 하루 검증과 공개 금고 코드」, 2026-11-15 — https://braindetox.kr/en/posts/pickle_ai_agent_first_look_vault_code.html
4. 디지털데일리 「[PLAY IT] 생활형 AI 라이징스타 ‘피클’ 써보니」 — https://www.ddaily.co.kr/page/view/2026110303331226363 ; Edaily English, 2026-11-25 — https://en.edaily.co.kr/news/eda202611255107/
5. Tilnote, 「피클 AI 에이전트 사용법 총정리 2026」(2차 자료, 02·050 번호·일본 사건) — https://tilnote.io/en/pages/6aef8c9b5f81b6d13c613dbe
6. Y Combinator, Pickle(W25) — https://www.ycombinator.com/companies/pickle-2
7. 한국경제 / 코리아센터 보도 — https://www.hankyung.com/article/2026112349581 , https://www.koreancenter.or.kr/news/articleView.html?idxno=1443834
8. Kernel `kernel-images` 및 소개 — https://github.com/kernel/kernel-images , https://unikraft.com/use-cases/scaling-browser-infrastructure
9. GitHub `pickle-com/credential-enclave` README — https://github.com/pickle-com/credential-enclave
10. ultrathink.ai, 2026-11-28 — https://ultrathink.ai/news/pickle-korea-400000-users-after-glasses ; 아시아경제 시드 보도 — https://www.asiae.co.kr/en/article/2025060508435949420
11. Google Play, 피클 앱 페이지·데이터 안전 — https://play.google.com/store/apps/details?id=com.pickle.client
12. APK 정적 분석: `com.pickle.client` 1.1.29(508535) `base.apk`·`split_config.arm64_v8a.apk`(매니페스트, dex 패키지, 에셋 `environment/document.json`, `operator-signing`, `html-artifact`, `dfp.html`)
13. crt.sh 인증서 투명성 로그 — `%.pickle.com`, `%.picklemem.com`

## 모습과 홈 화면 위젯

안드로이드 앱과 공식 도움말에서 확인한 원본 동작이다.

- 홈 화면 위젯은 2×2 와 2×1 이고 「대화」·「통화」 버튼이 있다. 누르면 각각 채팅과 통화가 열린다.
- 위젯에 두는 것은 이름·모습·그림뿐이다. 단색 모습이면 옅은 배경을 쓴다.
- 「모습 변경하기」에는 단색과 자음(맞춤 설정: 모양·재질 탭)이 있다. 미국·일본은 자음 대신 글자 없는 모양이다.
- 아이폰 위젯의 모양은 확인하지 못했다.
