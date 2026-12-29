#!/usr/bin/env bash
# PR 이 무엇을 바꿨나 — base…head 의 바뀐 파일을 보고 돌릴 잡을 고른다. 「문서」·갈래의 정의는 lanes.sh 에만 둔다.
#   bash scripts/ci/changed.sh <base> <head>   →  docs_only=true|false
#                                                 server=true|false   (서버 잡)
#                                                 app=true|false      (앱 잡)
#                                                 start=true|false    (start.sh 로 띄워 보는 잡 — 그 길의 파일이 바뀐 때만)
# 바뀐 파일이 없으면 docs_only=false·나머지 true(전체). git 이 실패하면 종료코드가 0 이 아니다.
# 어느 갈래인지 모르는 파일은 두 잡 다 돌린다.
set -euo pipefail
[ "$#" = 2 ] || { echo "쓰는 법: changed.sh <base> <head>" >&2; exit 2; }

# shellcheck source=scripts/ci/lanes.sh
. "$(dirname "$0")/lanes.sh"

# --no-renames: 코드를 docs/ 로 옮긴 것은 지운 쪽 경로도 봐야 한다.
files="$(git -c core.quotepath=false diff --no-renames --name-only "$1...$2")"
docs_only=false server=true app=true start=true
if [ -n "$files" ]; then
  docs_only=true server=false app=false start=false
  while IFS= read -r file; do
    if is_doc "$file"; then continue; fi
    docs_only=false
    case "$file" in
      start.sh | server/apps/fetcher/* | server/apps/extractor/* | deploy/check-automations.sh | docker-compose.prod.yml | docker-compose.stub.yml | deploy/egress/* | deploy/proxy/* | deploy/live-firewall.sh | deploy/vault-node/setup.sh | scripts/ci/start_* | \
        server/Dockerfile | server/entrypoint.sh | server/apps/api/src/app.ts | server/apps/api/src/config.ts | server/apps/api/src/routes/session.ts | \
        server/apps/api/src/password/* | server/apps/claude-bridge/* | scripts/ci/fake_claude.mjs | scripts/staging/client.mjs | \
        docker-compose.live.yml | docker-compose.voice.yml | voice-gateway/Dockerfile* | voice-gateway/requirements-cpu.txt | scripts/staging/call.* | scripts/staging/phone.mjs | scripts/staging/takeover.mjs) start=true ;;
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
echo "start=$start"
