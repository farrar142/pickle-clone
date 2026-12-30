#!/usr/bin/env bash
# livekit-sip 이미지의 이름. 태그는 입력(deploy/livekit-sip/Dockerfile)의 해시라 앱 커밋이 바뀌어도 그대로다.
#   bash scripts/ci/sip_image.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
hash="$(sha256sum deploy/livekit-sip/Dockerfile)"
printf 'ghcr.io/farrar142/pickle-clone:sip-%s\n' "${hash:0:16}"
