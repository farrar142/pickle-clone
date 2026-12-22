#!/usr/bin/env bash
# PR 에서 통과한 검사의 기록과, main 에서 다시 돌릴 검사 고르기.
#   bash scripts/ci/checked.sh name <tree|scripts|server|app> [커밋]
#       →  name=ci-pass-<갈래>-<sha>   pr-check 가 통과했을 때 남기는 artifact 이름.
#          tree 는 커밋의 tree, 나머지는 그 갈래 잡이 보는 파일들의 해시.
#   bash scripts/ci/checked.sh plan <커밋>
#       →  check=·scripts=·server=·app=true|false (true = 돌린다)
# plan 은 이 커밋과 tree 가 같은 PR 검사가 통과한 때만 건너뛴다. 그 PR 이 경로 때문에 안 돌린 갈래는
# 그 갈래 파일이 같은 다른 통과 기록이 있어야 건너뛴다. 기록이 없거나 조회가 실패하면 돌린다.
# 기록은 이 저장소 브랜치의 PR 에서 성공한 pr-check 실행 것만 믿는다(포크 PR 제외).
# 환경변수(plan): GITHUB_REPOSITORY, GH_TOKEN(actions: read). 시험: scripts/ci/checked_test.sh
set -euo pipefail
# shellcheck source=scripts/ci/lanes.sh
. "$(dirname "$0")/lanes.sh"

usage() { echo "쓰는 법: checked.sh name <tree|scripts|server|app> [커밋] | plan <커밋>" >&2; exit 2; }

record_name() { # 갈래 커밋
  local hash listing
  if [ "$1" = tree ]; then
    hash="$(git rev-parse --verify -q "$2^{tree}")"
  else
    listing="$(git -c core.quotepath=false ls-tree -r --full-tree "$2")"
    hash="$(while IFS= read -r line; do
      file="${line#*$'\t'}"
      if is_doc "$file"; then continue; fi
      lane="$(lane_of "$file")"
      if [ "$1" = scripts ] || [ "$lane" = "$1" ] || [ "$lane" = both ]; then
        printf '%s\n' "$line"
      fi
    done <<<"$listing" | git hash-object --stdin)"
  fi
  echo "ci-pass-$1-$hash"
}

# 믿을 수 있는 통과 기록이 있나. 조회나 해석이 실패하면 없는 것으로 친다.
passed() { # artifact 이름
  local found ids id run
  found="$(gh api "repos/$GITHUB_REPOSITORY/actions/artifacts?name=$1&per_page=20")" || return 1
  ids="$(jq -r --arg name "$1" '.artifacts[]
    | select(.name == $name and .expired == false)
    | .workflow_run
    | select(.head_repository_id != null and .head_repository_id == .repository_id)
    | .id' <<<"$found")" || return 1
  for id in $ids; do
    run="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$id")" || return 1
    if jq -e --arg repo "$GITHUB_REPOSITORY" '
      .path == ".github/workflows/pr-check.yml" and .event == "pull_request"
      and .conclusion == "success" and .head_repository.full_name == $repo' <<<"$run" >/dev/null; then
      echo "checked: $1 — 실행 $id 에서 통과" >&2
      return 0
    fi
  done
  return 1
}

plan() { # 커밋
  local scripts=true server=true app=true check=true lane name
  name="$(record_name tree "$1")"
  if passed "$name"; then
    for lane in scripts server app; do
      name="$(record_name "$lane" "$1")"
      if passed "$name"; then printf -v "$lane" false; fi
    done
    if [ "$scripts$server$app" = falsefalsefalse ]; then check=false; fi
  else
    echo "checked: $name 통과 기록 없음 — 전부 검사" >&2
  fi
  printf 'check=%s\nscripts=%s\nserver=%s\napp=%s\n' "$check" "$scripts" "$server" "$app"
}

case "${1:-}" in
  name)
    case "${2:-}" in tree | scripts | server | app) ;; *) usage ;; esac
    name="$(record_name "$2" "${3:-HEAD}")"
    echo "name=$name"
    ;;
  plan)
    [ "$#" = 2 ] || usage
    plan "$2"
    ;;
  *) usage ;;
esac
