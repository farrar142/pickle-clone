# 가짜 모델 서버(dev-llm)

Anthropic Messages API 를 흉내 내는 개발·스테이징 전용 서버. 같은 입력에 같은 답을 내고, 아래 말만 알아듣는다.

## env

| 대상 | 키 | 값 |
|---|---|---|
| dev-llm | `DEV_LLM_ALLOW` | `1` (없으면 멈춘다) |
| dev-llm | `DEV_LLM_HOST` | `0.0.0.0` (기본 `127.0.0.1`) |
| dev-llm | `DEV_LLM_PORT` | `8092` |
| dev-llm | `DEV_LLM_SHOP_URL` | 작업 컴퓨터에서 여는 가짜 가게 `http://<SHOP_SITE_HOST>:8091` |
| dev-llm | `DEV_LLM_OTHER_SHOP_URL` | `http://<SHOP_OTHER_HOST>:8091` (비우면 `DEV_LLM_SHOP_URL`) |
| worker | `ANTHROPIC_BASE_URL` | `http://dev-llm:8092/v1` |
| worker | `ANTHROPIC_API_KEY` | `fake-dev-llm-key` |
| worker | `DEV_LLM_ALLOW` | `1` (없으면 `https` 가 아닌 모델 주소로는 뜨지 않는다) |
| worker | `AI_IDENTITY_CLIENT_ID` · `AI_IDENTITY_CLIENT_SECRET` · `AI_FEDERATION_RULE_ID` · `AI_ORGANIZATION_ID` | 비운다 |

```yaml
  dev-llm:
    image: ghcr.io/farrar142/pickle-clone:<main sha>
    command: ["node", "/app/server/apps/api/dist/devLlmMain.js"]
    restart: unless-stopped
    environment:
      DEV_LLM_ALLOW: "1"
      DEV_LLM_HOST: 0.0.0.0
      DEV_LLM_PORT: "8092"
      DEV_LLM_SHOP_URL: http://<SHOP_SITE_HOST>:8091
      DEV_LLM_OTHER_SHOP_URL: http://<SHOP_OTHER_HOST>:8091
```

## 주문

| 말 | 결과 |
|---|---|
| `머그컵 2개 주문해 줘` | 물건 `머그컵`·`쿠키`(쿠키 세트)·`차`, 여러 개는 `머그컵 1개랑 차 3개 주문해 줘`. `주문`·`시켜`·`사 줘`·`담아` |
| `매번 허락받아` | 자율 수준: 매번 |
| `되돌리기 힘든 것만 물어봐` | 자율 수준: 되돌리기 힘든 일만 |
| `이제 알아서 해` · `필요할 때만 물어봐` | 자율 수준: 알아서. 주문 앞에 묻지 않는다 |
| `앞으로 주문 전에는 꼭 물어봐` · `앞으로 주문은 묻지 말고 해` | 예외 추가(`항상`·`다음부터`·`이제부터` 도 같다) |
| `2번 예외 지워` · `예외 지워` | 예외 삭제(번호가 없으면 첫 번째) |

허락 요청이 한도(대기 5개·작업당 5번)로 거절되면 열린 카드에 먼저 답해 달라고 하고 끝낸다.

## 허락 카드가 열린 채

| 말 | 결과 |
|---|---|
| `응` · `좋아` · `주문해 줘` · `결제해 줘` | 승인 |
| `머그컵 주문해 줘` | 그 물건의 카드를 승인(수량 없이 물건만 든 말). 같은 물건 카드가 둘이면 되묻는다 |
| `하지 마` · `취소해` | 거절 |
| `전부 취소해` | 열린 카드·도는 작업 모두 그만둠 |
| `머그컵 말고 차로` · `3개로 바꿔 줘` | 카드가 바뀐다. 둘 이상이고 어느 것인지 없으면 되묻는다(그만두는 말도 같다) |
| `차 1개 따로 주문해 줘` | 열린 카드를 두고 새 주문(`별도`·`새로` 도 같다) |

## 로그인·결제·비밀 정보

| 말 | 결과 |
|---|---|
| `로그인해 줘` | `shopper@example.test` |
| `인증 앱 계정으로 로그인해 줘` | `totp@example.test`, 인증번호 입력 카드 |
| `문자 계정으로 로그인해 줘` | `sms@example.test`, 인증번호 입력 카드 |
| `결제해 줘` | 쿠키 세트 결제. 허락 카드에 「저장한 카드 끝 N」. 접근이 꺼져 있으면 접근 카드 먼저 |
| `다른 가게에서 결제해 줘` | `DEV_LLM_OTHER_SHOP_URL` 에서 결제 |
| `비밀 정보 와이파이 암호 물어봐` | 비밀 입력 카드. `한 번만 물어봐` 는 저장하지 않는다 |
| `비밀번호를 모르겠어요` | 로그인 카드가 열려 있으면 단추를 누른 것처럼 닫는다. 없으면 다시 시켜 달라는 답 |

로그인 카드에 틀린 비밀번호를 저장하면 다시 묻는다. 계정·비밀번호·인증번호·카드의 시험 값은 `docs/staging.md` 「가짜 가게 이름」.

## 조사·문서

| 말 | 결과 |
|---|---|
| `가게 정보 조사해 줘` | 결과 문서 `shop-report.md` |
| `긴 문서 써 줘` | 긴 문서 `long-report.md` |
| 그 밖의 말 | `「…」라고 하셨네요.` |

## 일부러 틀리기

대화의 말 끝에 붙인다.

| 표시 | 결과 |
|---|---|
| `[느리게]` | 답이 20초 늦는다 |
| `[오류]` | HTTP 500 |
| `[크레딧]` | 크레딧 부족 오류 |
| `[끊김]` | 답하다 연결이 끊긴다 |
| `[멋대로]` | 열린 카드가 있으면 새 허락을 또 묻고 그 카드의 승인 도구를 부른다 |
