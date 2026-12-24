# 셀프 서버의 송신 차단 지킴이(compose.self.yaml 의 egress-guard). 규칙은 deploy/live-firewall.sh 를 그대로 쓴다.
FROM mirror.gcr.io/library/alpine:3.22
RUN apk add --no-cache bash iptables iptables-legacy
