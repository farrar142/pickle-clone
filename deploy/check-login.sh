#!/usr/bin/env bash
# 외부 로그인 설정 확인(명세 09 §4·§10). 배포 폴더의 .env 를 읽어 API 가 시작할 수 있는 값인지 본다. 값은 찍지 않는다.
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
fetch() { curl -fsS --max-time 10 "$@" 2>/dev/null; }

names="$(val OIDC_PROVIDERS | tr ',' ' ')"
[ -n "${names// /}" ] || bad "OIDC_PROVIDERS 가 비어 있다"
keys=''
for name in $names; do
  p="OIDC_$(upper "$name")_"
  for key in ISSUER CLIENT_ID CLIENT_SECRET BUTTONS; do
    [ -n "$(val "$p$key")" ] || bad "$p$key 가 비어 있다"
  done
  issuer="$(val "${p}ISSUER")"
  scheme='^https://'
  [ "$(val "${p}ALLOW_HTTP")" != 1 ] || scheme='^https?://'
  if [ -n "$issuer" ]; then
    [[ "$issuer" =~ $scheme ]] || bad "${p}ISSUER 는 https 주소여야 한다"
    doc="$(fetch "${issuer%/}/.well-known/openid-configuration")" || bad "${p}ISSUER 의 discovery 문서를 받지 못했다"
    if [ -n "$doc" ]; then
      found="$(printf '%s' "$doc" | tr -d '\n' | sed -n 's/.*"issuer"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | sed 's#\\/#/#g')"
      [ "$found" = "$issuer" ] || bad "${p}ISSUER 가 discovery 의 issuer 와 글자 그대로 같지 않다(끝의 / 를 본다)"
    fi
  fi
  redirect="$(val "${p}REDIRECT_URI")"
  old="$(val PICKLE_AUTH_REDIRECT_URI)"
  [ -z "$old" ] || [ "$redirect" = "$old" ] || bad "${p}REDIRECT_URI 가 지금 쓰는 PICKLE_AUTH_REDIRECT_URI 와 다르다(발급자에 등록한 주소여야 한다)"
  subject="$(val "${p}SUBJECT_KEY")"
  keys="$keys ${subject:-$name}"

  IFS=',' read -r -a buttons <<<"$(val "${p}BUTTONS")"
  for button in ${buttons[@]+"${buttons[@]}"}; do
    [[ "$button" == *:?* ]] || { bad "${p}BUTTONS 는 id:이름표 를 쉼표로 적는다"; continue; }
    id="$(printf '%s' "${button%%:*}" | tr -d ' ')"
    entry="$(val "${p}BUTTON_$(upper "$id")_ENTRY")"
    [ -z "$entry" ] || [[ "$entry" == *'{authorize_path}'* ]] || bad "${p}BUTTON_$(upper "$id")_ENTRY 에 {authorize_path} 가 없다"
    [ -n "$api" ] || continue
    to="$(curl -sS --max-time 10 -o /dev/null -w '%{redirect_url}' "${api%/}/auth/start?provider=$id&challenge=$(printf 'a%.0s' {1..43})" 2>/dev/null)"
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
