#!/usr/bin/env bash
# 모델 env 검사가 지금 compose 는 통과시키고, 값이 어긋나거나 실제 자격이 새면 잡는지 본다.
#   bash scripts/ci/model_env_check_test.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

node scripts/ci/model_env_check.mjs

expect_fail() { # expect_fail <덧씌울 compose 내용> <있어야 할 줄>
  printf "$1" >"$tmp/overlay.yml"
  if out="$(node scripts/ci/model_env_check.mjs "$tmp/overlay.yml" 2>&1)"; then
    echo "✗ 통과하면 안 된다: $2" >&2
    exit 1
  fi
  grep -qF "$2" <<<"$out" || { echo "$out" >&2; exit 1; }
}

for service in voice api; do
  expect_fail "services:\n  $service:\n    environment:\n      ANTHROPIC_BASE_URL: \"\"\n" "스테이징: $service 의 ANTHROPIC_BASE_URL"
done
expect_fail 'services:\n  api:\n    environment:\n      ANTHROPIC_BASE_URL: other\n' '운영: api 의 ANTHROPIC_BASE_URL'
# 연결 설정도 서비스끼리 같아야 한다.
for name in CONNECTIONS_ENABLED GOOGLE_CLIENT_ID; do
  expect_fail "services:\n  voice:\n    environment:\n      $name: \"\"\n" "스테이징: voice 의 $name"
done
# 어느 서비스든 .env 의 자격을 받으면 잡는다.
expect_fail 'services:\n  live:\n    environment:\n      LEAK: ${ANTHROPIC_API_KEY}\n' '스테이징: live 에 .env 의 ANTHROPIC_API_KEY'
echo "✓ 어긋난 값과 새는 자격을 잡는다"
