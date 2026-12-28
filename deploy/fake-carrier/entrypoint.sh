#!/bin/sh
set -eu
ip="$(hostname -i | cut -d' ' -f1)"
sed -i "s/FAKE_IP/$ip/g" /etc/asterisk/pjsip.conf /etc/kamailio/kamailio.cfg
asterisk -f &
exec kamailio -DD -E
