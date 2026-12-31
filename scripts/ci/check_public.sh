#!/usr/bin/env bash
# 공개 저장소 검사 — 추적 파일에 공개 저장소에 둘 수 없는 것이 남지 않았는지 git grep 으로 본다.
# 걸리면 파일:줄과 종류만 알리고 실패한다(걸린 값은 로그에 다시 찍지 않는다).
# 도구가 검사를 하지 못하면(PCRE 없는 git, perl 없음) 통과가 아니라 실패다. 시스템 grep -P 는 쓰지 않는다(macOS 에 없다).
#
# 막는 것은 「꼴」로 적는다 — 실제 호스트·도메인 값은 이 목록에 넣지 않는다.
#   ip     IPv4 주소(루프백 127.*, 0.0.0.0, 문서용 192.0.2.*·198.51.100.*·203.0.113.* 와 클라우드 메타데이터 169.254.169.254 는 허용,
#          네 마디 판 번호 `version = "1.2.1.0"`·`이름-1.2.1.0` 은 주소가 아님)
#          대역 표기(`10.240.0.0/16` 처럼 .0 으로 끝나고 /접두가 붙은 것)는 주소가 아니라 범위라 허용
#   host   내부 호스트 꼴(*.internal·*.lan·*.home.arpa·*.ts.net). Docker 가 정한 이름 host.docker.internal 은 허용
#   token  토큰·키 꼴(GitHub·Slack·AWS·Anthropic·OpenAI 토큰, 개인 키, Discord 웹훅 URL)
#   role   내부 역할 이름
#   path   내부 폴더 경로(/home/<사용자>, /Users/<사용자>, 작업 폴더 이름)
#   word   저장소에 적을 수 없는 낱말. 목록은 저장소 밖에서 환경 변수 PUBLIC_DENY_WORDS(줄바꿈·쉼표 구분, CI 는 같은 이름의 Secret)로
#          받고, 대소문자 없이 모든 파일의 내용과 경로를 본다. 비면 이 갈래는 건너뛴다.
# 예시는 example.com·example.test, 경로는 /home/<사용자> 처럼 꺾쇠로 쓴다.
#
#   bash scripts/ci/check_public.sh          이 저장소를 검사한다
#   ROOT=<git 폴더> bash scripts/ci/check_public.sh   다른 git 저장소를 검사한다(시험용)
set -uo pipefail

root="${ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
# 이 검사와 그 시험은 패턴·나쁜 예를 담으므로 뺀다.
exclude=(':!scripts/ci/check_public.sh' ':!scripts/ci/check_public_test.sh')

octet='(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])'
rules=(
  "ip|(?<![0-9.-])(?<!version = \")(?!(?:[0-9]{1,3}\.){3}0/[0-9]{1,2}(?![0-9]))(?!127\.|0\.0\.0\.0(?![0-9])|192\.0\.2\.|198\.51\.100\.|203\.0\.113\.|169\.254\.169\.254(?![0-9]))(?:${octet}\.){3}${octet}(?![0-9.])"
  'host|[A-Za-z0-9-](?<!(?<![A-Za-z0-9.-])host\.docker)\.(?:internal|lan|home\.arpa|ts\.net)\b'
  'token|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|sk-(?:ant-)?[A-Za-z0-9_-]{20,})|-----BEGIN [A-Z ]*PRIVATE KEY-----|discord(?:app)?\.com/api/webhooks/'
  'role|대표|대장|조율자'
  'path|/home/[a-z_][a-z0-9_.-]*|/Users/[A-Za-z][A-Za-z0-9_.-]*|orca/workspaces|~/workspace/'
)

# 구성 그림 html 의 내장 아이콘은 SVG path 좌표(`1.23.82.72` 꼴)가 주소로 보인다. path 데이터 글자만으로 된 `d=` 값만 지우고 ip 규칙을 건다.
diagrams='docs/diagrams/*.html'
diagram_hits() {
  local file lines
  while IFS= read -r -d '' file; do
    lines="$(PATTERN="$1" perl -ne 's/\bd=(["\x27])[Mm][MmZzLlHhVvCcSsQqTtAaEe0-9 .,+-]*\1//g; print "$.\n" if /$ENV{PATTERN}/' "$root/$file")" || return 1
    [ -z "$lines" ] || printf '%s\n' "$lines" | sed "s|^|$file:|"
  done < <(git -C "$root" ls-files -z -- "$diagrams")
}

# git grep 은 1 이 「없음」이고 그보다 크면 검사를 못 한 것이다.
search() {
  git -C "$root" -c core.quotepath=false grep -n -I "$@"
  [ $? -le 1 ]
}
cannot() {
  echo "✗ $1 검사를 할 수 없다(도구가 실패했다)" >&2
  exit 2
}

fail=0
for rule in "${rules[@]}"; do
  kind="${rule%%|*}"
  pattern="${rule#*|}"
  # docs/ 는 설계 문서라 역할 이야기가 정당하게 들어간다 — 토큰·IP·호스트 꼴은 본다(스테이징 tailnet 주소가 docs 로 샌 적 있다).
  ex=("${exclude[@]}")
  case "$kind" in role|path) ex+=(':!docs/') ;; esac
  # 컴퓨터 네트워크 서브넷 풀 기본값(.env.example)과, 사설 대역 계산·차단 확인이 일인 launcher·fetcher 앱·core 의 publicAddress·PC 의 집 안 주소 판정만 주소 표기를 허용한다.
  [ "$kind" != ip ] || ex+=(':!.env.example' ':!server/apps/launcher/' ':!server/apps/fetcher/' ':!server/packages/core/src/base/publicAddress.ts' ':!deploy/check_automations_test.sh' ':!pc/agent/src/homeAddress.ts' ':!pc/agent/tests/home*.test.ts' ':!pc/agent/tests/popupHold.test.ts' ":!$diagrams")
  found="$(search -P -e "$pattern" -- . "${ex[@]}")" || cannot "$kind"
  hits="$(printf '%s' "$found" | cut -d: -f1,2)"
  if [ "$kind" = ip ]; then
    drawn="$(diagram_hits "$pattern")" || cannot "$kind"
    [ -z "$drawn" ] || hits="$(printf '%s\n%s' "$hits" "$drawn" | sed '/^$/d')"
  fi
  if [ -n "$hits" ]; then
    echo "✗ $kind:" >&2
    echo "$hits" | sed 's/^/    /' >&2
    fail=1
  fi
done

words="$(printf '%s\n' "${PUBLIC_DENY_WORDS:-}" | tr ',\r' '\n\n' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//; /^$/d')"
if [ -n "$words" ]; then
  denied() {
    grep -i -F -f <(printf '%s\n' "$words") "$@"
    [ $? -le 1 ]
  }
  # 경로에 낱말이 든 파일은 이름을 찍으면 값이 드러나므로 수만 알린다.
  files="$(git -C "$root" -c core.quotepath=false ls-files)" || cannot word
  paths="$(printf '%s\n' "$files" | denied -c)" || cannot word
  found="$(search -i -F -f <(printf '%s\n' "$words") -- .)" || cannot word
  hits="$(printf '%s' "$found" | cut -d: -f1,2)"
  [ -z "$hits" ] || hits="$(printf '%s\n' "$hits" | denied -v)" || cannot word
  if [ -n "$hits" ] || [ "$paths" != 0 ]; then
    echo "✗ word:" >&2
    [ -z "$hits" ] || echo "$hits" | sed 's/^/    /' >&2
    [ "$paths" = 0 ] || echo "    경로에 금지어가 든 파일 ${paths}개" >&2
    fail=1
  fi
fi

if [ "$fail" = 1 ]; then
  echo "공개 저장소에 둘 수 없는 것이 남아 있다(파일:줄 — 지우거나 example.com·<사용자> 꼴로 바꾼다)" >&2
  exit 1
fi
echo "✓ 공개 저장소 검사 통과"
