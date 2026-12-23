#!/usr/bin/env bash
# 모델 env 검사가 지금 compose 는 통과시키고, voice 의 값 하나가 worker 와 어긋나면 잡는지 본다.
#   bash scripts/ci/model_env_check_test.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

node scripts/ci/model_env_check.mjs

printf 'services:\n  voice:\n    environment:\n      ANTHROPIC_BASE_URL: ""\n' >"$tmp/drop.yml"
if out="$(node scripts/ci/model_env_check.mjs "$tmp/drop.yml" 2>&1)"; then
  echo "✗ voice 에서 모델 주소가 달라도 통과한다" >&2
  exit 1
fi
grep -qF '스테이징: voice 의 ANTHROPIC_BASE_URL' <<<"$out" || { echo "$out" >&2; exit 1; }
echo "✓ 어긋난 값을 잡는다"
