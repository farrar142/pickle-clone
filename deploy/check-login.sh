#!/usr/bin/env bash
# 외부 로그인 설정 확인(명세 09 §4·§10). 배포 폴더의 .env 를 읽어 API 가 받아들일 값인지 보고, 실제 발급자의
# discovery·jwks·token·authorization·버튼 주소에 물어본다. 사용자 코드는 만들지 않는다. 비밀값은 찍지도 명령줄에 싣지도 않는다.
#   bash deploy/check-login.sh [<.env 경로>]        넣은 값 확인(병합·배포 전)
#   bash deploy/check-login.sh <.env 경로> <API 주소>  배포 뒤, 버튼마다 발급자로 넘어가는지까지
set -uo pipefail
env_file="${1:-${PICKLE_DEPLOY_DIR:-.}/.env}"
api="${2:-}"
[ -r "$env_file" ] || { echo "읽을 수 없다: .env 파일" >&2; exit 2; }

failed=0
bad() { echo "실패: $*" >&2; failed=1; }
# compose 처럼 마지막 줄이 이기고, 바깥 따옴표는 뗀다.
val() {
  local v
  v="$(sed -n "s/^$1=//p" "$env_file" | tail -n 1 | tr -d '\r')"
  case "$v" in \"*\") v="${v#\"}"; v="${v%\"}" ;; \'*\') v="${v#\'}"; v="${v%\'}" ;; esac
  printf '%s' "$v"
}
upper() { printf '%s' "$1" | tr '[:lower:]' '[:upper:]'; }
fetch() { curl -fsS --max-time 7 "$@" 2>/dev/null; }
# JSON 문자열 값 하나. 발급자 문서에 필요한 만큼만 읽는다.
json_str() { printf '%s' "$1" | tr -d '\n' | sed -n "s/.*\"$2\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" | sed 's#\\/#/#g'; }
# JavaScript 의 encodeURIComponent 와 같다(api 가 그렇게 보낸다).
urlenc() {
  local LC_ALL=C s="$1" i c
  for ((i = 0; i < ${#s}; i++)); do
    c="${s:i:1}"
    case "$c" in [a-zA-Z0-9._~\!\*\'\(\)-]) printf '%s' "$c" ;; *) printf '%%%02X' "$(($(printf '%d' "'$c") & 255))" ;; esac
  done
}
# 브라우저가 여는 주소. 오류 화면이나 오류로 되돌리는 답이면 실패다.
opens() {
  local out code to
  out="$(curl -sS --max-time 7 -o /dev/null -w '%{http_code} %{redirect_url}' "$1" 2>/dev/null)" || return 1
  code="${out%% *}"
  to="${out#* }"
  local error_re='[?&#]error='
  [[ "$code" == [23]?? ]] && ! [[ "$to" =~ $error_re ]]
}
# 틀린 코드를 토큰 주소에 보낸다. 클라이언트 자격이 맞으면 invalid_grant, 틀리면 invalid_client 가 온다.
token_error() { # <토큰 주소> <client_id> <client_secret> <redirect_uri> <본문에 싣기 1|0>
  local config
  quote() { local v="${1//\\/\\\\}"; printf '"%s"' "${v//\"/\\\"}"; }
  config="data-urlencode = $(quote "redirect_uri=$4")"
  if [ "$5" = 1 ]; then
    config+=$'\n'"data-urlencode = $(quote "client_id=$2")"$'\n'"data-urlencode = $(quote "client_secret=$3")"
  else
    config+=$'\n'"user = $(quote "$(urlenc "$2"):$(urlenc "$3")")"
  fi
  local body
  body="$(printf '%s\n' "$config" | curl -sS --max-time 7 -d grant_type=authorization_code -d code=check-login-invalid \
    -d code_verifier=check-login-invalid-check-login-invalid-0000 -H 'accept: application/json' -K - "$1" 2>/dev/null)" || return 1
  json_str "$body" error
}

names="$(val OIDC_PROVIDERS | tr ',' ' ')"
[ -n "${names// /}" ] || bad "OIDC_PROVIDERS 가 비어 있다"
keys=''
seen_names=' '
seen_ids=' '
name_re='^[a-z0-9_]{1,32}$'
fixed_re='(^|&)(client_id|redirect_uri|response_type|scope|state|nonce|code_challenge|code_challenge_method)(=|&|$)'
redirect_re='^https?://[^/]+(/.*)?/auth/callback(/[a-z0-9_]+)?([?#].*)?$'
old_issuer="$(val PICKLE_AUTH_ISSUER)"
for name in $names; do
  [[ "$name" =~ $name_re ]] || { bad "OIDC_PROVIDERS 의 이름은 영문 소문자·숫자·_ 만 쓴다"; continue; }
  [[ "$seen_names" != *" $name "* ]] || bad "OIDC_PROVIDERS 에 같은 이름이 두 번 있다"
  seen_names+="$name "
  p="OIDC_$(upper "$name")_"
  for key in ISSUER CLIENT_ID CLIENT_SECRET BUTTONS; do
    [ -n "$(val "$p$key")" ] || bad "$p$key 가 비어 있다"
  done
  issuer="$(val "${p}ISSUER")"
  client="$(val "${p}CLIENT_ID")"
  secret="$(val "${p}CLIENT_SECRET")"
  scheme='^https://'
  [ "$(val "${p}ALLOW_HTTP")" != 1 ] || scheme='^https?://'
  redirect="$(val "${p}REDIRECT_URI")"
  old="$(val PICKLE_AUTH_REDIRECT_URI)"
  [ -z "$old" ] || [ "$redirect" = "$old" ] || bad "${p}REDIRECT_URI 가 지금 쓰는 PICKLE_AUTH_REDIRECT_URI 와 다르다(발급자에 등록한 주소여야 한다)"
  [ -n "$redirect" ] || { base="$(val PUBLIC_BASE_URL)"; redirect="${base%/}/auth/callback/$name"; }
  [[ "$redirect" =~ $redirect_re ]] || bad "${p}REDIRECT_URI 의 경로는 /auth/callback 이거나 /auth/callback/<이름> 이어야 한다"

  subject="$(val "${p}SUBJECT_KEY")"
  subject="${subject:-$name}"
  case "$subject" in self | password) bad "${p}SUBJECT_KEY 에 self·password 는 쓸 수 없다" ;; esac
  [[ " $keys " != *" $subject "* ]] || bad "OIDC_*_SUBJECT_KEY 가 겹친다"
  keys="$keys $subject"
  # 다른 발급자·클라이언트를 'oidc' 로 읽으면 기존 사용자가 새 사용자가 된다.
  if [ "$subject" = oidc ] && [ -n "$old_issuer" ]; then
    [ "${issuer%/}" = "${old_issuer%/}" ] || bad "${p}ISSUER 가 PICKLE_AUTH_ISSUER 와 다르다"
    [ "$client" = "$(val PICKLE_AUTH_CLIENT_ID)" ] || bad "${p}CLIENT_ID 가 PICKLE_AUTH_CLIENT_ID 와 다르다"
  fi

  authorize=''
  if [ -n "$issuer" ]; then
    [[ "$issuer" =~ $scheme ]] || bad "${p}ISSUER 는 https 주소여야 한다"
    doc="$(fetch "${issuer%/}/.well-known/openid-configuration")" || bad "${p}ISSUER 의 discovery 문서를 받지 못했다"
    if [ -n "$doc" ]; then
      [ "$(json_str "$doc" issuer)" = "$issuer" ] || bad "${p}ISSUER 가 discovery 의 issuer 와 글자 그대로 같지 않다(끝의 / 를 본다)"
      authorize="$(json_str "$doc" authorization_endpoint)"
      token="$(json_str "$doc" token_endpoint)"
      jwks="$(json_str "$doc" jwks_uri)"
      [[ "$authorize" =~ $scheme ]] || { bad "${p}ISSUER 의 discovery 에 authorization_endpoint 가 없거나 https 가 아니다"; authorize=''; }
      if [[ "$jwks" =~ $scheme ]]; then
        [[ "$(fetch "$jwks" | tr -d ' \n')" == *'"keys":[{'*'"kty":'* ]] || bad "${p}ISSUER 의 jwks 에서 서명 키를 받지 못했다"
      else
        bad "${p}ISSUER 의 discovery 에 jwks_uri 가 없거나 https 가 아니다"
      fi
      if [[ "$token" =~ $scheme ]]; then
        post=0
        [[ "$(printf '%s' "$doc" | tr -d ' \n')" =~ \"token_endpoint_auth_methods_supported\":\[[^]]*client_secret_post ]] && post=1
        if [ -n "$client" ] && [ -n "$secret" ]; then
          got="$(token_error "$token" "$client" "$secret" "$redirect" "$post")"
          [ "$got" = invalid_grant ] || bad "${p}CLIENT_ID·CLIENT_SECRET 를 발급자가 받지 않는다(토큰 주소의 답: ${got:-없음})"
        fi
      else
        bad "${p}ISSUER 의 discovery 에 token_endpoint 가 없거나 https 가 아니다"
      fi
    fi
  fi

  # api 가 만드는 것과 같은 인가 요청.
  query=''
  if [ -n "$authorize" ]; then
    scope="$(val "${p}SCOPE")"
    query="response_type=code&client_id=$(urlenc "$client")&redirect_uri=$(urlenc "$redirect")&scope=$(urlenc "${scope:-openid profile email}")"
    query+="&state=check-login&nonce=check-login&code_challenge=$(printf 'a%.0s' {1..43})&code_challenge_method=S256"
    sep='?'
    [[ "$authorize" != *'?'* ]] || sep='&'
    opens "$authorize$sep$query" || bad "${p%_}: 발급자가 인가 요청을 받지 않는다(CLIENT_ID 와 REDIRECT_URI 등록을 본다)"
  fi

  IFS=',' read -r -a buttons <<<"$(val "${p}BUTTONS")"
  for button in ${buttons[@]+"${buttons[@]}"}; do
    [[ "$button" == *:?* ]] || { bad "${p}BUTTONS 는 id:이름표 를 쉼표로 적는다"; continue; }
    id="$(printf '%s' "${button%%:*}" | tr -d ' ')"
    [[ "$id" =~ $name_re ]] || { bad "${p}BUTTONS 의 id 는 영문 소문자·숫자·_ 만 쓴다"; continue; }
    [[ "$seen_ids" != *" $id "* ]] || bad "OIDC_*_BUTTONS 의 id 가 겹친다"
    seen_ids+="$id "
    bp="${p}BUTTON_$(upper "$id")_"
    params="$(val "${bp}PARAMS")"
    [[ ! "$params" =~ $fixed_re ]] || bad "${bp}PARAMS 로 인가 요청의 고정 값은 바꿀 수 없다"
    entry="$(val "${bp}ENTRY")"
    if [ -n "$entry" ]; then
      [[ "$entry" == *'{authorize_path}'* ]] || bad "${bp}ENTRY 에 {authorize_path} 가 없다"
      [[ "$entry" =~ $scheme ]] || bad "${bp}ENTRY 는 https 주소여야 한다"
    fi
    if [ -n "$authorize" ]; then
      full="$authorize$sep${params:+$params&}$query"
      if [ -n "$entry" ]; then
        path="/${full#*://*/}"
        target="${entry//'{authorize_path}'/$(urlenc "$path")}"
      else
        target="$full"
      fi
      opens "$target" || bad "버튼 $id 의 발급자 주소가 답하지 않는다"
    fi
    [ -n "$api" ] || continue
    to="$(curl -sS --max-time 7 -o /dev/null -w '%{redirect_url}' "${api%/}/auth/start?provider=$id&app_challenge=$(printf 'a%.0s' {1..43})" 2>/dev/null)"
    want="${entry%%'{authorize_path}'*}"
    case "$to" in
      "" | */app/ticket\?*) bad "버튼 $id 가 발급자로 넘어가지 않는다" ;;
      *) [ -z "$want" ] || [[ "$to" == "$want"* ]] || bad "버튼 $id 가 ENTRY 와 다른 곳으로 넘어간다" ;;
    esac
  done
done
# 지금까지의 외부 신원은 'oidc' 로 저장돼 있다. 다른 값이면 기존 사용자가 모두 처음 온 사람이 된다.
if [ -n "$(val PICKLE_AUTH_ISSUER)" ] && [ -n "${names// /}" ]; then
  [[ " $keys " == *' oidc '* ]] || bad "쓰던 발급자의 OIDC_<N>_SUBJECT_KEY 는 oidc 여야 한다"
fi

[ "$failed" = 0 ] && echo "로그인 설정 확인 통과"
exit "$failed"
