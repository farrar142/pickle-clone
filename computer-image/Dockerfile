# 작업 컴퓨터 이미지(넷째 조각 명세 §4): 다이제스트로 고정한 headful 위에 neko 설정과 Chromium 정책만 얹는다.
# 이 폴더를 바꾸면 computer-image 워크플로가 amd64·arm64 로 굽는다. 쓰는 다이제스트는 옆의 image 파일에 고정한다.
FROM docker.io/onkernel/chromium-headful@sha256:66b51faeb121dffaf06711a80d0886f2397c72b03b243369b121da30192615aa

COPY --chmod=0644 neko.yaml /etc/neko/neko.yaml
COPY --chmod=0644 policy.json /etc/chromium/policies/managed/pickle.json

# 보는 사람이 있을 때 neko 를 바로 끄려면 KILL 이어야 한다(기본 신호는 11~14초 동안 영상이 계속 간다).
RUN sed -i '/^\[program:neko\]$/a stopsignal=KILL\nstopasgroup=true\nkillasgroup=true' /etc/supervisor/conf.d/services/neko.conf \
  && grep -q '^stopsignal=KILL$' /etc/supervisor/conf.d/services/neko.conf
# neko 를 켜기 전에도 화면이 1280x720 이게 한다(그대로면 2048x1536 로 떴다가 직접 조작 때 페이지가 다시 그려진다).
RUN sed -i '/^ *Modes /s/Modes /Modes "1280x720_60.00" /' /etc/neko/xorg.conf \
  && grep -q 'Modes "1280x720_60.00" "' /etc/neko/xorg.conf
