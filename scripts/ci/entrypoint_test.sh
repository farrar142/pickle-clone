#!/usr/bin/env bash
# server/entrypoint.sh 의 연락처 해시 키 만들기.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd)"
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT
run() { env -i PATH="$PATH" "$@" sh "$root/server/entrypoint.sh" sh -c 'printf %s "${PHONEBOOK_KEY:-}"'; }

[ -z "$(run)" ] || { echo "키 디렉터리가 없으면 만들지 않는다" >&2; exit 1; }
[ "$(run PICKLE_KEYS_DIR="$dir" PHONEBOOK_KEY=mine)" = mine ] && [ ! -e "$dir/phonebook.key" ] || { echo "적은 값을 쓴다" >&2; exit 1; }
for i in 1 2 3 4; do run PICKLE_KEYS_DIR="$dir" > "$dir/out$i" & done
wait
first="$(cat "$dir/out1")"
[[ "$first" =~ ^[0-9a-f]{64}$ ]] || { echo "64자 hex 가 아니다" >&2; exit 1; }
for i in 2 3 4; do [ "$(cat "$dir/out$i")" = "$first" ] || { echo "같이 뜬 것끼리 키가 다르다" >&2; exit 1; }; done
[ "$(run PICKLE_KEYS_DIR="$dir")" = "$first" ] || { echo "다시 뜨면 같은 키를 쓴다" >&2; exit 1; }
[ "$(ls "$dir" | grep -c '^phonebook')" = 1 ] || { echo "임시 파일이 남았다" >&2; exit 1; }
echo ok
