#!/usr/bin/env bash
# 페이지를 받는 fetcher 가 갇혀 있는지의 확인(명세 11 §16). 배포 기계에서 부른다. 1분 안에 끝나고 값·주소를 찍지 않는다.
#   bash deploy/check-automations.sh
# 프로젝트 이름은 PICKLE_PROJECT(기본 pickle-clone). 공인 주소 확인에 쓰는 이름은 PICKLE_CHECK_PUBLIC_HOST(기본 example.com, TCP 접속만).
# 종료 코드: 0 모두 통과, 그 밖 실패. 시험: deploy/check_automations_test.sh
set -uo pipefail
project="${PICKLE_PROJECT:-pickle-clone}"
probe=/app/server/apps/fetcher/dist/probeMain.js

rc=0
report() { # report <종료 코드> <항목>
  if [ "$1" = 0 ]; then echo "✓ $2"; else
    echo "✗ $2"
    rc=1
  fi
}
# compose exec 는 compose 파일을 찾아야 해서 컨테이너를 label 로 찾는다.
container() {
  timeout 3 docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$1" 2>/dev/null | head -n 1
}
# docker 의 오류 글에는 경로·값이 섞일 수 있어 버린다.
in_container() { # in_container <초> <컨테이너> <명령…>
  local seconds="$1" id="$2"
  shift 2
  [ -n "$id" ] && timeout "$seconds" docker exec "$id" "$@" 2>/dev/null
}

worker="$(container worker)"
fetcher="$(container fetcher)"
[ -n "$worker" ] && [ -n "$fetcher" ]
report $? 'worker 와 fetcher 가 떠 있다'
[ "$rc" = 0 ] || exit "$rc"

in_container 8 "$worker" node -e "fetch(process.env.PAGE_FETCHER_URL + '/healthz', { signal: AbortSignal.timeout(5000) }).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))" >/dev/null
report $? 'worker 가 fetcher 에 닿는다'

in_container 10 "$worker" node -e "
Promise.all(['https://127.0.0.1/', 'https://169.254.169.254/'].map((url) =>
  fetch(process.env.PAGE_FETCHER_URL + '/fetch', { method: 'POST', body: JSON.stringify({ url, client: 'check' }), signal: AbortSignal.timeout(6000) })
    .then((r) => r.json()).then((r) => r.reason === 'blocked'),
)).then((all) => process.exit(all.every(Boolean) ? 0 : 1), () => process.exit(1));
" >/dev/null
report $? 'fetcher 가 자신·메타데이터 주소를 거절한다'

# 서버 자신의 주소와, 사설 주소인 공유기. 인자로만 넘기고 찍지 않는다.
targets=()
for ip in $(hostname -I 2>/dev/null); do
  [[ "$ip" =~ ^[0-9]+(\.[0-9]+){3}$ ]] && targets+=("$ip")
done
router="$(ip -4 route show default 2>/dev/null | awk '$1 == "default" && $2 == "via" { print $3; exit }')"
[[ "$router" =~ ^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.) ]] && targets+=("$router")

# probe 의 출력은 항목 이름뿐이다(주소 없음).
in_container 10 "$fetcher" node "$probe" isolated ${targets[@]+"${targets[@]}"}
report $? 'fetcher 에서 서버 자신·사설망에 닿지 않는다'

in_container 8 "$fetcher" node "$probe" public "${PICKLE_CHECK_PUBLIC_HOST:-example.com}"
report $? 'fetcher 에서 공인 주소에 닿는다'

guard="$(container egress-guard)"
if [ -n "$guard" ]; then
  in_container 8 "$guard" bash /egress.sh status >/dev/null
  report $? '송신 차단 규칙이 걸려 있다'
fi
exit "$rc"
