#!/usr/bin/env bash
# PR 이 무엇을 바꿨나 — base…head 의 바뀐 파일을 보고 돌릴 잡을 고른다. 「문서」·갈래의 정의는 lanes.sh 에만 둔다.
#   bash scripts/ci/changed.sh <base> <head>   →  docs_only=true|false
#                                                 server=true|false   (서버 잡)
#                                                 app=true|false      (앱 잡)
#                                                 self=true|false     (셀프 서버를 띄워 보는 잡 — 그 길의 파일이 바뀐 때만)
# 바뀐 파일이 없으면 docs_only=false·나머지 true(전체). git 이 실패하면 종료코드가 0 이 아니다.
# 어느 갈래인지 모르는 파일은 두 잡 다 돌린다.
set -euo pipefail
[ "$#" = 2 ] || { echo "쓰는 법: changed.sh <base> <head>" >&2; exit 2; }

# shellcheck source=scripts/ci/lanes.sh
. "$(dirname "$0")/lanes.sh"

# --no-renames: 코드를 docs/ 로 옮긴 것은 지운 쪽 경로도 봐야 한다.
files="$(git -c core.quotepath=false diff --no-renames --name-only "$1...$2")"
docs_only=false server=true app=true self=true
if [ -n "$files" ]; then
  docs_only=true server=false app=false self=false
  while IFS= read -r file; do
    if is_doc "$file"; then continue; fi
    docs_only=false
    case "$file" in
      compose.self.yaml | docker-compose.prod.yml | deploy/self/* | deploy/live-firewall.sh | server/apps/launcher/* | scripts/ci/self_smoke.* | server/Dockerfile | server/entrypoint.sh | server/self-setup.sh | \
        server/apps/api/src/app.ts | server/apps/api/src/config.ts | server/apps/api/src/routes/selfAuth.ts | server/apps/api/src/routes/session.ts | \
        server/apps/claude-bridge/* | server/packages/db/src/self* | scripts/ci/self_bridge.yaml | scripts/ci/fake_claude.mjs | \
        server/apps/vault-gate/* | server/packages/vault/* | deploy/vault-node/* | scripts/ci/self_vault.* | scripts/ci/self_connect.* | scripts/ci/self_domain.sh | scripts/staging/client.mjs | scripts/staging/connect.mjs | scripts/staging/proactive.mjs) self=true ;;
    esac
    case "$(lane_of "$file")" in
      server) server=true ;;
      app) app=true ;;
      both) server=true app=true ;;
    esac
  done <<<"$files"
fi
echo "docs_only=$docs_only"
echo "server=$server"
echo "app=$app"
echo "self=$self"
