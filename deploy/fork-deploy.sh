#!/usr/bin/env bash
# 포크의 자동 배포(.github/workflows/deploy.yml)가 부른다: 내 서버에 ssh 로 들어가 DEPLOY_SHA 를 받아 ./start.sh 를 돌린다.
# 실패하면 전에 띄웠던 커밋으로 되돌려 ./start.sh 를 다시 돌리고 0 이 아닌 값으로 끝낸다. 값(열쇠·주소·계정)은 찍지 않는다.
# 시험: deploy/fork_deploy_test.sh
set -euo pipefail
umask 077

names=(DEPLOY_HOST DEPLOY_USER DEPLOY_SSH_KEY DEPLOY_KNOWN_HOSTS)
missing=()
for name in "${names[@]}"; do [ -n "${!name:-}" ] || missing+=("$name"); done
if [ "${#missing[@]}" = "${#names[@]}" ]; then
  echo "배포 값이 없어 아무것도 하지 않는다."
  exit 0
fi
[ "${#missing[@]}" = 0 ] || { echo "Secrets 가 모자라다: ${missing[*]}" >&2; exit 1; }
[[ "${DEPLOY_SHA:-}" =~ ^[0-9a-f]{40}$ ]] || { echo "DEPLOY_SHA 가 커밋이 아니다" >&2; exit 1; }

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
printf '%s\n' "$DEPLOY_SSH_KEY" | tr -d '\r' >"$tmp/key"
printf '%s\n' "$DEPLOY_KNOWN_HOSTS" | tr -d '\r' >"$tmp/known_hosts"

# 서버에서 돌 것. 호스트 열쇠는 DEPLOY_KNOWN_HOSTS 에 있는 것만 믿는다.
ssh -i "$tmp/key" -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile="$tmp/known_hosts" -o GlobalKnownHostsFile=/dev/null -o ServerAliveInterval=30 \
  "$DEPLOY_USER@$DEPLOY_HOST" "bash -s -- $(printf '%q %q' "${DEPLOY_DIR:-pickle-clone}" "$DEPLOY_SHA")" <<'REMOTE'
main() {
  set -euo pipefail
  cd "$1"
  # 배포 로그는 누구나 볼 수 있을 수 있어 초대 코드·주소를 찍지 않는다.
  export PICKLE_UNATTENDED=1
  local before
  before="$(git rev-parse HEAD)"
  git fetch -q origin main
  git merge -q --ff-only "$2"
  ./start.sh </dev/null && return 0
  echo "배포가 실패했다. 전에 띄웠던 커밋으로 되돌린다." >&2
  git reset -q --keep "$before"
  ./start.sh </dev/null || echo "되돌려 띄우기도 실패했다. 서버에서 ./start.sh 를 돌려 본다." >&2
  return 1
}
main "$@"
REMOTE
