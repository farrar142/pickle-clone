#!/usr/bin/env bash
# check-login.sh 시험. curl 을 흉내로 바꿔 돈다.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cat >"$tmp/curl" <<'STUB'
#!/usr/bin/env bash
case "$*" in *s3cret-value*) echo '비밀값이 명령줄에 있다' >&2; exit 99 ;; esac
case "$*" in
  *openid-configuration*) echo '{"issuer":"https://idp.test","authorization_endpoint":"https://idp.test/authorize","token_endpoint":"https://idp.test/token","jwks_uri":"https://idp.test/jwks","token_endpoint_auth_methods_supported":["client_secret_post"]}' ;;
  */jwks) echo "{\"keys\":[${NO_KEYS:-{\"kty\":\"OKP\"\}}]}" ;;
  */token) if grep -q 'client_secret=s3cret-value"'; then echo '{"error":"invalid_grant"}'; else echo '{"error":"invalid_client"}'; fi ;;
  *auth/start?provider=google\&app_challenge=*) printf 'https://idp.test/login/google?next=x' ;;
  *auth/start*) ;;
  *https://idp.test/authorize*redirect_uri=https%3A%2F%2Fapp.test*) printf '302 https://app.test/auth/callback?code=x' ;;
  *https://idp.test/authorize*) printf '400 ' ;;
  *https://idp.test/login/google?next=%2Fauthorize*) printf '302 https://accounts.test/' ;;
  *) printf '404 ' ;;
esac
STUB
chmod +x "$tmp/curl"
export PATH="$tmp:$PATH"

good=(
  'PICKLE_AUTH_ISSUER=https://idp.test'
  'PICKLE_AUTH_CLIENT_ID=id'
  'PICKLE_AUTH_REDIRECT_URI=https://app.test/auth/callback'
  'OIDC_PROVIDERS=main'
  'OIDC_MAIN_ISSUER=https://idp.test'
  'OIDC_MAIN_CLIENT_ID=id'
  'OIDC_MAIN_CLIENT_SECRET=s3cret-value'
  'OIDC_MAIN_REDIRECT_URI=https://app.test/auth/callback'
  'OIDC_MAIN_SUBJECT_KEY=oidc'
  'OIDC_MAIN_BUTTONS=google:Google로 계속하기'
  'OIDC_MAIN_BUTTON_GOOGLE_ENTRY=https://idp.test/login/google?next={authorize_path}'
)
run() { # <이름> <기대 종료 코드> <덧붙일 줄> [API 주소]
  printf '%s\n' "${good[@]}" "$3" >"$tmp/env"
  local code=0 out
  out="$(bash "$here/check-login.sh" "$tmp/env" ${4:+"$4"} 2>&1)" || code=$?
  [ "$code" = "$2" ] || { echo "$1: 종료 코드 $code, 기대 $2: $out" >&2; exit 1; }
  [[ "$out" != *s3cret-value* ]] || { echo "$1: 비밀값을 찍었다" >&2; exit 1; }
}
run '맞는 값' 0 ''
run '배포 뒤' 0 '' http://api.test
run '빈 비밀값' 1 'OIDC_MAIN_CLIENT_SECRET='
run 'issuer 끝의 /' 1 'OIDC_MAIN_ISSUER=https://idp.test/'
run '돌아올 주소' 1 'OIDC_MAIN_REDIRECT_URI=https://app.test/auth/callback/main'
run '저장 키' 1 'OIDC_MAIN_SUBJECT_KEY=main'
run '틀린 비밀값' 1 'OIDC_MAIN_CLIENT_SECRET=other'
run '다른 클라이언트' 1 'OIDC_MAIN_CLIENT_ID=other'
run '버튼 주소가 답하지 않음' 1 'OIDC_MAIN_BUTTON_GOOGLE_ENTRY=https://idp.test/none?next={authorize_path}'
run '고정 값 덮기' 1 'OIDC_MAIN_BUTTON_GOOGLE_PARAMS=state=x'
NO_KEYS=' ' run '서명 키 없음' 1 ''
run '넘어가지 않는 버튼' 1 'OIDC_MAIN_BUTTONS=other:다른' http://api.test
echo "check-login 시험 통과"
