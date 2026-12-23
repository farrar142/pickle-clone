#!/bin/sh
# 패키지 시험 전에 의존 패키지를 짓는다. 앞 단계에서 이미 지었으면(PICKLE_BUILT=1, CI) 건너뛴다.
[ -n "$PICKLE_BUILT" ] || pnpm --filter "${1:-$npm_package_name^...}" build
