#!/usr/bin/env bash
# start.sh 가 차례로 짓고 받는 것을 함께 미리 해 둔다(CI 시간만 줄인다). 빌드 캐시와 받은 층만 남기고 start.sh 가 쓰는 태그는 달지 않는다 —
# start.sh 가 빌드를 빠뜨리면 뜨지 않는다. 여기서 실패해도 넘어간다: 판정은 start.sh 가 한다.
# 실행 사이에 남는 캐시는 없다. 빈 기계를 그대로 보는 갈래(다리)는 이 스크립트를 부르지 않는다.
set -uo pipefail
cd "$(dirname "$0")/../.."

pids=()
warm() {
  docker build -q "$@" >/dev/null &
  pids+=($!)
}
warm -f server/Dockerfile -t prewarm/app .
warm -f server/Dockerfile --target extractor -t prewarm/extractor .
warm -f server/Dockerfile --target voice -t prewarm/voice .
warm -f voice-gateway/Dockerfile -t prewarm/voice-cpu .
warm -t prewarm/egress deploy/egress
# compose 파일에 다이제스트로 적힌 이미지.
grep -hoE '(mirror\.gcr\.io|cgr\.dev|ghcr\.io)/[^ }"]+@sha256[:][0-9a-f]{64}' docker-compose.prod.yml docker-compose.live.yml docker-compose.voice.yml |
  sort -u | xargs -P 4 -n 1 docker pull -q >/dev/null &
pids+=($!)
for pid in "${pids[@]}"; do wait "$pid" || echo "미리 짓기·받기 하나가 실패했다 — start.sh 가 다시 한다" >&2; done
