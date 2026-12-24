# 송신 차단 지킴이(docker-compose.prod.yml 의 egress 프로필). 규칙은 deploy/live-firewall.sh 를 그대로 쓴다.
FROM mirror.gcr.io/library/alpine:3.22
RUN apk add --no-cache bash iptables iptables-legacy
