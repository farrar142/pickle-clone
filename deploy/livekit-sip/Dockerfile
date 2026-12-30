# livekit-sip v1.30.0 에 TCP/TLS 발신에서 최종 응답을 놓치는 것(https://github.com/livekit/sip/issues/950)의 수정만 얹는다.
# 원본의 build/sip/Dockerfile 을 따른다(Apache-2.0). release.yml 이 이 파일의 해시를 태그로 올리고 compose 두 곳이 그 태그를 쓴다.
# 수정이 든 정식 버전이 나오면: compose 의 image 를 mirror.gcr.io/livekit/sip:<버전>@sha256 로 되돌리고 이 폴더·scripts/ci/sip_image.sh·release.yml 의 sip-image 잡을 지운다.
FROM mirror.gcr.io/library/golang:1.26@sha256:32e4116251cf38ec753a68834050bf4c973d3fd6678ffc02a0d932d1bcd4b0f3 AS builder

WORKDIR /workspace

RUN apt-get update && apt-get install -y pkg-config libopus-dev libopusfile-dev libsoxr-dev

# v1.30.0 과 수정 커밋(https://github.com/livekit/sip/pull/995). 둘 다 sha 로 고정한다.
ARG BASE=7ab5167db70e2f3d3c6d41f8c8734073e03abb14
ARG FIX=697751b47def22fdec3c494f3483d015d30dae4c
RUN git init -q . \
  && git fetch -q --depth 2 https://github.com/livekit/sip.git "$FIX" \
  && git fetch -q --depth 1 https://github.com/livekit/sip.git "$BASE" \
  && git checkout -q "$BASE" \
  && git diff "$FIX^" "$FIX" | git apply

RUN go mod download

# 수정에 딸린 원본 시험. 이름이 바뀌어 하나도 안 돌면 실패한다.
RUN go test -count=1 -v -run '^TestSIPResponseAfterTransactionDone$' ./pkg/sip/ > /tmp/test.log 2>&1 \
  && grep -e '--- PASS: TestSIPResponseAfterTransactionDone' /tmp/test.log || { cat /tmp/test.log; exit 1; }

RUN CGO_ENABLED=1 GOOS=linux go build -a \
  -ldflags "-X github.com/livekit/sip/version.Version=1.30.0+995" \
  -o livekit-sip ./cmd/livekit-sip

# Apache-2.0 §4: 라이선스·NOTICE 를 싣고 고친 파일을 적는다.
RUN mkdir /licenses && cp LICENSE.txt NOTICE /licenses/ \
  && { echo "livekit-sip $BASE (v1.30.0) with the changes of $FIX (livekit/sip#995). Modified files:"; git diff --name-only; } > /licenses/CHANGES

FROM mirror.gcr.io/library/debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979

RUN apt-get update && \
    apt-get install -y libopus0 libopusfile0 libsoxr0 ca-certificates && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

COPY --from=builder /workspace/livekit-sip /bin/
COPY --from=builder /licenses /usr/share/doc/livekit-sip/

LABEL org.opencontainers.image.source="https://github.com/farrar142/pickle-clone" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.description="livekit-sip v1.30.0 + livekit/sip#995"

WORKDIR /sip

ENTRYPOINT ["livekit-sip", "--config=/sip/config.yaml"]
