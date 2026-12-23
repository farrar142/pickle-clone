#!/usr/bin/env bash
# PR 병합. PR 의 검사가 본 뒤 main 이 앞으로 갔으면, main 을 합친 상태의 typecheck 가 통과해야 squash 병합한다.
#   bash scripts/ci/merge.sh <PR 번호>
# 각각 초록인 두 PR 이 겹쳐 main 이 깨지는 것을 막는다. 시험은 다시 돌리지 않는다. 시험: scripts/ci/merge_test.sh
set -euo pipefail
# shellcheck source=scripts/ci/lanes.sh
. "$(dirname "$0")/lanes.sh"

pr="${1:?쓰는 법: merge.sh <PR 번호>}"
tmp="$(mktemp -d)"
trap 'git worktree remove --force "$tmp/tree" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT

head="$(gh pr view "$pr" --json headRefOid -q .headRefOid)"
git fetch -q origin main "pull/$pr/head"

# TS 를 건드리지 않는 PR 은 typecheck 를 깨지 않는다.
server=false
while IFS= read -r file; do
  if ! is_doc "$file" && [ "$(lane_of "$file")" != app ]; then server=true; fi
done <<<"$(git diff --name-only "origin/main...$head")"

checked=''
while [ "$server" = true ]; do
  base="$(git rev-parse origin/main)"
  [ "$base" != "$checked" ] || break
  git merge-base --is-ancestor "$base" "$head" && break
  echo "main(${base:0:7})을 합쳐 typecheck 한다"
  git worktree remove --force "$tmp/tree" >/dev/null 2>&1 || true
  git worktree add -q --detach "$tmp/tree" "$head"
  git -C "$tmp/tree" merge -q --no-edit "$base" || { echo "main 과 충돌한다 — PR 에 main 을 받는다" >&2; exit 1; }
  (cd "$tmp/tree" && pnpm install --frozen-lockfile --prefer-offline >/dev/null && pnpm typecheck) || {
    echo "main 을 합치면 typecheck 가 깨진다 — 병합하지 않는다" >&2
    exit 1
  }
  checked="$base"
  # 도는 사이에 main 이 또 갔으면 다시 본다.
  git fetch -q origin main
done

gh pr merge "$pr" --squash --match-head-commit "$head"
