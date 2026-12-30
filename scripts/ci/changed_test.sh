#!/usr/bin/env bash
# scripts/ci/changed.sh 시험 — 임시 로컬 저장소. 네트워크 없음.
#   bash scripts/ci/changed_test.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
changed="$here/changed.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
export GIT_CONFIG_GLOBAL=/dev/null
git init -q -b main "$tmp"
cd "$tmp"
mkdir -p server/apps/api docs android/app schema scripts/ci
echo a >server/apps/api/a.ts
echo a >android/app/a.kt
echo a >docs/a.md
git add -A
git commit -q -m base
base=$(git rev-parse HEAD)

pass=0 fail=0
check() {  # 이름, 기대 출력(docs_only server app [start, 없으면 false])
  local name="$1" want="$2" got
  case "$want" in *start=*) ;; *) want="$want start=false" ;; esac
  got="$(bash "$changed" "$base" HEAD | tr '\n' ' ' | sed 's/ $//')"
  if [ "$got" = "$want" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    echo "실패: $name ($got, 기대 $want)"
  fi
}
change() { # 파일... — 바꾸고 커밋, 끝나면 base 로 되돌린다
  for f in "$@"; do mkdir -p "$(dirname "$f")"; echo "$RANDOM" >>"$f"; done
  git add -A
  git commit -q -m c
}
reset() { git reset -q --hard "$base"; }

check '바뀐 것 없음은 전체' 'docs_only=false server=true app=true start=true'
change docs/b.md voice-gateway/README.md; check '문서만' 'docs_only=true server=false app=false'; reset
change README.md; check '서버 시험이 읽는 README 는 서버 잡' 'docs_only=false server=true app=false'; reset
change docs/dev-llm.md docs/c.md; check '서버 시험이 읽는 dev-llm 문서는 서버 잡' 'docs_only=false server=true app=false'; reset
change server/apps/api/a.ts; check '서버만' 'docs_only=false server=true app=false'; reset
change server/README.md; check 'server 안 md 는 문서가 아니다' 'docs_only=false server=true app=false'; reset
change android/app/a.kt; check '앱만' 'docs_only=false server=false app=true'; reset
change iosApp/README.md docs/c.md; check 'iosApp 은 앱 잡' 'docs_only=false server=false app=true'; reset
change pc/agent/a.ts; check 'pc 는 서버 잡' 'docs_only=false server=true app=false'; reset
change voice-gateway/a.py; check '음성 게이트웨이는 scripts 잡만' 'docs_only=false server=false app=false'; reset
change schema/x.json; check '스키마는 둘 다' 'docs_only=false server=true app=true'; reset
change .github/workflows/x.yml; check '워크플로는 둘 다' 'docs_only=false server=true app=true'; reset
change scripts/ci/x.sh docs/c.md; check 'CI 스크립트는 둘 다' 'docs_only=false server=true app=true'; reset
change pnpm-lock.yaml docs/c.md; check '잠금 파일은 서버' 'docs_only=false server=true app=false'; reset
change start.sh; check '시작 명령은 띄워 본다' 'docs_only=false server=true app=false start=true'; reset
change server/apps/api/src/config.ts; check '설정 읽기가 바뀌면 띄워 본다' 'docs_only=false server=true app=false start=true'; reset
change docs/staging.md scripts/staging/check.mjs server/apps/worker/src/run/loop/base.ts server/apps/worker/src/run/loop/tool.ts server/apps/worker/src/run/loop/wait.ts server/packages/core/src/task/permission.ts server/packages/core/src/purchase/vaultInput.ts server/apps/worker/tests/purchase/secretInput.test.ts server/apps/worker/tests/task/takeover.test.ts
check '#977: 서버와 스테이징 확인은 앱을 켜지 않는다' 'docs_only=false server=true app=false'; reset
change deploy/deploy.sh docker-compose.staging.yml; check '배포 파일은 앱을 켜지 않는다' 'docs_only=false server=true app=false'; reset
change deploy/vault-node/upstream-commit; check '앱이 읽는 업스트림 커밋은 둘 다' 'docs_only=false server=true app=true'; reset
# 서버 시험이 읽는 앱 파일은 서버 잡도 돌린다. 목록은 서버 시험에서 찾는다.
read_by_server=$(grep -rhoE "(\.\./)+(android|iosApp)/[^'\"\`]+" "$here"/../../server/{apps,packages}/*/tests | sed -E 's#^(\.\./)+##' | sort -u)
[ -n "$read_by_server" ] || { echo "서버 시험이 읽는 앱 파일을 찾지 못했다"; exit 1; }
for f in $read_by_server; do
  change "$f"; check "서버 시험이 읽는 $f" 'docs_only=false server=true app=true'; reset
done
change android/app/a.kt scripts/staging/check.mjs; check '앱과 함께 바뀌면 앱도' 'docs_only=false server=true app=true'; reset
change schema/x.json scripts/staging/check.mjs; check '프로토콜과 함께 바뀌면 둘 다' 'docs_only=false server=true app=true'; reset
change scripts/x.sh; check '모르는 스크립트는 둘 다' 'docs_only=false server=true app=true'; reset
change foo.bin; check '모르는 파일은 둘 다' 'docs_only=false server=true app=true'; reset
git rm -q server/apps/api/a.ts && git commit -q -m rm; check '지운 서버 파일' 'docs_only=false server=true app=false'; reset
echo "changed.sh 시험: 통과 $pass, 실패 $fail"
[ "$fail" = 0 ]
