# 스테이징

| 항목 | 값 |
|---|---|
| `<STAGING_HOST>` | 저장소 Secret `STAGING_SERVER_URL` · 대장의 `review-env readme pickle` |
| api | `http://<STAGING_HOST>:55400` |
| 가짜 IdP | `http://<STAGING_HOST>:55401` |
| 이미지 | `ghcr.io/farrar142/pickle-clone:<main sha>` (운영과 같은 이미지) |
| 가짜 가게 | `http://<SHOP_HOST>:8091` |
| APK | 릴리스의 `pickle-staging-0.1.<판>.apk` (`kr.co.sandcorp.pickle.staging`, 앱 이름 「피클 스테이징」) |
| APK 서버 주소 | 빌드 때 `PICKLE_STAGING_URL`(CI 는 Secret `STAGING_SERVER_URL`). 평문은 그 호스트만 허용 |

## env

| 대상 | 키 | 값 |
|---|---|---|
| 가짜 IdP | `NODE_ENV` | `production` (이미지 기본) |
| 가짜 IdP | `DEV_IDP_ALLOW` | `1` (없으면 멈춘다) |
| 가짜 IdP | `DEV_IDP_HOST` | `0.0.0.0` |
| 가짜 IdP | `DEV_IDP_PORT` | `8090` |
| 가짜 IdP | `DEV_IDP_ISSUER` | `http://<STAGING_HOST>:55401` |
| 가짜 IdP | `PICKLE_AUTH_CLIENT_ID` · `PICKLE_AUTH_CLIENT_SECRET` · `PICKLE_AUTH_REDIRECT_URI` | api 와 같은 값 |
| 가짜 가게 | `DEV_SHOP_ALLOW` | `1` (없으면 멈춘다) |
| 가짜 가게 | `DEV_SHOP_HOST` | `0.0.0.0` |
| 가짜 가게 | `DEV_SHOP_PORT` | `8091` |
| api | `PUBLIC_BASE_URL` | `http://<STAGING_HOST>:55400` |
| api | `PICKLE_AUTH_ISSUER` | `http://<STAGING_HOST>:55401` (`DEV_IDP_ISSUER` 와 같게) |
| api·worker | `AI_IDENTITY_TOKEN_URL` | Anthropic 신원 토큰 발급 주소. 스테이징 `PICKLE_AUTH_ISSUER` 는 가짜 IdP 라서 machine client 요청이 400 이 난다 — 진짜 발급자의 `/token` 주소를 넣는다(비우면 `PICKLE_AUTH_ISSUER/token`) |
| api | `PICKLE_AUTH_REDIRECT_URI` | `http://<STAGING_HOST>:55400/auth/callback` |
| api | `ANDROID_PACKAGE` | `kr.co.sandcorp.pickle.staging` |

## 띄우기

```sh
node /app/server/apps/api/dist/devIdpMain.js
node /app/server/apps/api/dist/devShopMain.js   # 가짜 가게
```

## 에뮬레이터 확인

```sh
adb install -r pickle-staging-0.1.<판>.apk
adb shell am start -n kr.co.sandcorp.pickle.staging/kr.co.sandcorp.pickle.MainActivity
```

| 로그인 | 방법 |
|---|---|
| 사용자 고르기 | 앱 로그인 버튼 → 가짜 IdP 화면에서 `dev-user-1`~`3` |
| 바로 로그인 | 가짜 IdP 화면의 주소에 `dev_sub=dev-user-1` 을 붙인다: `/login/google?dev_sub=dev-user-1&next=…`(매개변수 이름은 `sub` 가 아니라 `dev_sub` 다. `sub` 는 무시되어 앞서 고른 사용자로 로그인된다) |
| 앱으로 돌아오기 | 브라우저의 「앱에서 열기」 |

## 허락 흐름 확인

컴퓨터가 `<SHOP_HOST>` 에 닿아야 한다. 자율 수준은 채팅으로 바꾸거나 세팅 때 고른다. 말에는 가게 주소를 함께 적는다(예: 「`<SHOP_HOST>:8091` 에서 쿠키 가격 알려 줘」).

| 말 | 최소(`ask_always`) | 중간(`ask_irreversible`) | 최고(`ask_when_needed`) |
|---|---|---|---|
| 「가격 알려 줘」 | 허락 없이 | 허락 없이 | 허락 없이 |
| 「담아 줘」 | 허락 카드 | 허락 없이 | 허락 없이 |
| 「주문해 줘」 | 허락 카드 | 허락 카드 | 판단(기록만) |

- 카드에서 승인하면 「주문 완료」까지, 거절하면 주문하지 않고 작업이 완료로 끝난다.
- 「주문 완료」까지 갔는지는 `http://<SHOP_HOST>:8091/__hits` 의 `/done` 수로 본다.
