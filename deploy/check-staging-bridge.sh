#!/usr/bin/env bash
# 스테이징의 리뷰용 「진짜 모델」이 켜졌는지(docs/staging.md). 스테이징 기계에서 부른다. 1분 안에 끝나고 값·주소를 찍지 않는다.
#   bash deploy/check-staging-bridge.sh
# 프로젝트 이름은 PICKLE_PROJECT(기본 pickle-staging). 짧은 haiku 부름을 한 번 한다(구독을 쓴다).
# 종료 코드: 0 모두 통과, 그 밖 실패. 시험: deploy/check_staging_bridge_test.sh
set -uo pipefail
project="${PICKLE_PROJECT:-pickle-staging}"

check() { # check <항목> <명령…>: 실패하면 거기서 끝낸다. 오류 글에는 값이 섞일 수 있어 버린다.
  local name="$1"
  shift
  if "$@" >/dev/null 2>&1; then
    echo "✓ $name"
  else
    echo "✗ $name"
    exit 1
  fi
}
# compose exec 는 compose 파일을 찾아야 해서 컨테이너를 label 로 찾는다.
container() {
  timeout 3 docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$1" 2>/dev/null | head -n 1
}

worker="$(container worker)"
check 'worker 가 떠 있다' test -n "$worker"
bridge="$(container claude-bridge)"
check 'claude-bridge 가 떠 있다(COMPOSE_PROFILES 에 claude-bridge)' test -n "$bridge"
check 'worker 가 시험용 배포다' timeout 5 docker exec "$worker" sh -c '[ "$DEV_CLOCK_ALLOW" = 1 ] && [ "$DEV_LLM_ALLOW" = 1 ]'
check 'worker 에 다리 설정이 있다(.env 의 STAGING_BRIDGE_TOKEN)' timeout 5 docker exec "$worker" sh -c '[ -n "$MODEL_BRIDGE_URL" ] && [ -n "$MODEL_BRIDGE_TOKEN" ]'
check '다리에 구독 토큰이 있다(.env.claude-bridge)' timeout 5 docker exec "$bridge" sh -c '[ -n "$CLAUDE_CODE_OAUTH_TOKEN" ]'
check 'haiku 부름 한 번이 된다' timeout 40 docker exec "$worker" node -e "
fetch(process.env.MODEL_BRIDGE_URL + '/v1/messages', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-api-key': process.env.MODEL_BRIDGE_TOKEN },
  body: JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 16, messages: [{ role: 'user', content: '네 라고만 답해' }] }),
  signal: AbortSignal.timeout(35000),
}).then((r) => r.ok ? r.json() : null).then((r) => process.exit(r?.content?.length ? 0 : 1), () => process.exit(1));
"
