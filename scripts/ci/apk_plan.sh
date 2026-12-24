#!/usr/bin/env bash
# 태그 앞부분은 TAG_PREFIX(기본 android-, 포크는 app-).
# 이 커밋에서 APK 를 낼까 — 직전 push 가 아니라 마지막으로 APK 를 낸 릴리스(태그 android-N)와 비교한다.
# release 의 대기 실행은 하나뿐이라 취소될 수 있고, 취소된 실행의 앱 변경도 다음 실행이 봐야 한다(#161).
#   bash scripts/ci/apk_plan.sh <sha>   →  app=true|false   (태그와 전체 이력이 있어야 한다. 모르면 true)
set -euo pipefail
[ "$#" = 1 ] || { echo "쓰는 법: apk_plan.sh <sha>" >&2; exit 2; }
here="$(cd "$(dirname "$0")" && pwd)"
sha="$1"

decide() { echo "apk_plan: $2" >&2; echo "app=$1"; exit 0; }

last="$(git tag --list "${TAG_PREFIX:-android-}*" --merged "$sha" --sort=-v:refname 2>/dev/null | sed -n 1p)" || last=""
[ -n "$last" ] || decide true '앞선 릴리스를 못 찾았다'
base="$(git rev-parse --verify -q "$last^{commit}")" || decide true "$last 의 커밋을 못 찾았다"
[ "$base" != "$(git rev-parse --verify -q "$sha^{commit}")" ] || decide false "$last 가 이미 이 커밋이다"
out="$(bash "$here/changed.sh" "$base" "$sha")" || decide true "$last 와 비교하지 못했다"
app="$(sed -n 's/^app=//p' <<<"$out")"
decide "${app:-true}" "$last 와 비교"
