#!/usr/bin/env bash
# scripts/ci/apt_install.sh 시험 — apt-get·dpkg 는 가짜다.
#   bash scripts/ci/apt_install_test.sh
set -euo pipefail
cd "$(dirname "$0")"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
printf '#!/bin/sh\n' >"$tmp/dpkg"
# install 은 MODE 대로: hang-once 는 첫 번만 멈추고, fail 은 늘 실패한다.
cat >"$tmp/apt-get" <<'STUB'
#!/usr/bin/env bash
case " $* " in *" install "*) ;; *) exit 0 ;; esac
echo x >>"$CALLS"
case "$MODE" in
  hang-once) [ "$(wc -l <"$CALLS")" -gt 1 ] || exec sleep infinity ;;
  fail) exit 100 ;;
esac
STUB
chmod +x "$tmp/dpkg" "$tmp/apt-get"
run() { : >"$tmp/calls"; PATH="$tmp:$PATH" CALLS="$tmp/calls" MODE="$1" APT_LIMIT=1 bash apt_install.sh pkg >"$tmp/out" 2>&1; }
fail() { echo "$1" >&2; cat "$tmp/out" >&2; exit 1; }

run hang-once || fail "멈춘 설치를 끊고 다시 받지 않는다"
[ "$(wc -l <"$tmp/calls")" = 2 ] || fail "두 번째 시도에서 끝나지 않는다"
if run fail; then fail "끝내 받지 못했는데 성공이다"; fi
[ "$(wc -l <"$tmp/calls")" = 2 ] || fail "두 번 시도하지 않는다"
grep -q '::error::' "$tmp/out" || fail "까닭을 알리지 않는다"
echo "통과"
