#!/bin/sh
set -eu
# 인증서를 붙여 주지 않은 곳(스테이징)은 처음 뜰 때 만든다. livekit-sip 은 같은 볼륨의 ca.crt 를 믿는다.
if [ ! -f /certs/server.crt ]; then
  d="$(mktemp -d)"
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=fake-ca -keyout "$d/ca.key" -out "$d/ca.crt" 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -subj /CN=fake-carrier -keyout "$d/server.key" -out "$d/server.csr" 2>/dev/null
  echo subjectAltName=DNS:fake-carrier > "$d/ext"
  openssl x509 -req -in "$d/server.csr" -CA "$d/ca.crt" -CAkey "$d/ca.key" -CAcreateserial -days 3650 -extfile "$d/ext" -out "$d/server.crt" 2>/dev/null
  mkdir -p /certs
  chmod 644 "$d/ca.crt" "$d/server.crt" "$d/server.key"
  cp "$d/ca.crt" "$d/server.key" /certs/
  cp "$d/server.crt" /certs/
  rm -rf "$d"
fi
ip="$(hostname -i | cut -d' ' -f1)"
sed -i "s/FAKE_IP/$ip/g" /etc/asterisk/pjsip.conf /etc/kamailio/kamailio.cfg
asterisk -f &
exec kamailio -DD -E
