#!/usr/bin/env bash
# 고정한 OpenSSL 보다 새 3.5.x 릴리스가 있는지 본다(openssl-check.yml).
#   bash scripts/ci/openssl_latest.sh   →  pinned=3.5.N
#                                           latest=3.5.M
#                                           newer=true|false
# 태그 목록은 표준 입력이 있으면 거기서 읽고(시험), 없으면 공식 저장소에서 받는다. 못 받으면 종료코드가 0 이 아니다.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
script="${OPENSSL_BUILD_SCRIPT:-$here/../../android/crypto/build-libcrypto.sh}"

pinned="$(sed -n 's/^VERSION=\(3\.5\.[0-9][0-9]*\)$/\1/p' "$script")"
[ -n "$pinned" ] || { echo "openssl_latest: 고정한 판을 못 읽었다($script)" >&2; exit 1; }
if [ -t 0 ] || [ "${1:-}" = --remote ]; then
  tags="$(git ls-remote --tags https://github.com/openssl/openssl 'openssl-3.5.*')"
else
  tags="$(cat)"
fi
latest="$(sed -n 's|.*refs/tags/openssl-\(3\.5\.[0-9][0-9]*\)$|\1|p' <<<"$tags" | sort -t. -k3 -n | tail -1)"
[ -n "$latest" ] || { echo "openssl_latest: 3.5.x 태그가 없다" >&2; exit 1; }
newer=false
if [ "${latest##*.}" -gt "${pinned##*.}" ]; then newer=true; fi
printf 'pinned=%s\nlatest=%s\nnewer=%s\n' "$pinned" "$latest" "$newer"
