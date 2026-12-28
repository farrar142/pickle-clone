# 시험용 가짜 상대(명세 14 §18.2). 업체처럼 TLS·SRTP·407 digest·G.711·RFC 4733 을 쓴다.
# 앞의 Kamailio 가 TLS 와 407, 번호별 거절을 맡고 뒤의 Asterisk 가 받아서 음성을 틀고 DTMF 를 적는다.
# Alpine 3.22 부터의 kamailio-tls 6.0 은 시작하다 죽어 3.21 을 쓴다.
FROM mirror.gcr.io/library/alpine:3.21@sha256:bc21487101ae47172509130ee1092cc273a831968d64b617776d1f69c81e42ab
RUN apk add --no-cache asterisk asterisk-srtp kamailio kamailio-tls espeak-ng sox openssl \
  && rm -rf /etc/asterisk/* /etc/kamailio/*
COPY asterisk/ /etc/asterisk/
COPY kamailio.cfg tls.cfg /etc/kamailio/
COPY entrypoint.sh /entrypoint.sh
COPY audio.sh /tmp/audio.sh
RUN sh /tmp/audio.sh /var/lib/asterisk/sounds/fake && rm /tmp/audio.sh
ENTRYPOINT ["sh", "/entrypoint.sh"]
HEALTHCHECK --interval=1s --timeout=3s --retries=30 CMD asterisk -rx 'core waitfullybooted' >/dev/null && nc -z "$(hostname -i | cut -d' ' -f1)" 5061
