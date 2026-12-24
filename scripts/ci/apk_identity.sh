#!/usr/bin/env bash
# 새 APK 가 직전 릴리스의 APK 를 덮어 까는 같은 앱인지 본다 — applicationId, 서명 인증서, App Link 호스트, (주면) 서버 주소.
#   bash scripts/ci/apk_identity.sh <직전.apk> <새.apk> [서버 주소]
# 값은 로그에 찍지 않는다(비밀에서 온다). 읽지 못하면 실패한다. 도구는 AAPT2·APKSIGNER 로 바꾼다(시험용).
set -euo pipefail
[ "$#" -ge 2 ] || { echo "쓰는 법: apk_identity.sh <직전.apk> <새.apk> [서버 주소]" >&2; exit 2; }
old="$1" new="$2" url="${3:-}"

tool() { ls "${ANDROID_HOME:?ANDROID_HOME 이 없다}"/build-tools/*/"$1" | sort -V | tail -1; }
aapt2="${AAPT2:-$(tool aapt2)}"
apksigner="${APKSIGNER:-$(tool apksigner)}"

app_id() { "$aapt2" dump packagename "$1"; }
cert() { "$apksigner" verify --print-certs "$1" | sed -n 's/.*certificate SHA-256 digest: //p' | sort -u; }
hosts() { "$aapt2" dump xmltree --file AndroidManifest.xml "$1" | sed -n 's/.*android:host([^)]*)="\([^"]*\)".*/\1/p' | sort -u; }

same() { # 이름 읽는-함수
  local before after
  before="$("$2" "$old")" && after="$("$2" "$new")" || { echo "✗ $1 을(를) 읽지 못했다: $(basename "$new")" >&2; exit 1; }
  [ -n "$before" ] && [ "$before" = "$after" ] || { echo "✗ $1 이(가) 직전 릴리스와 다르다: $(basename "$new")" >&2; exit 1; }
}
same applicationId app_id
same '서명 인증서' cert
same 'App Link 호스트' hosts

# 서버 주소는 BuildConfig 상수라 dex 문자열 표에 「길이·글자·NUL」로 온전히 들어 있다. 앞부분만 같은 주소는 걸리지 않는다.
if [ -n "$url" ]; then
  for apk in "$old" "$new"; do
    URL="$url" python3 -I - "$apk" <<'PY' || { echo "✗ 서버 주소가 직전 릴리스와 다르다: $(basename "$new")" >&2; exit 1; }
import os, re, sys, zipfile
url = os.environ['URL'].strip().rstrip('/').encode()
needle = bytes([len(url)]) + url + b'\0'
with zipfile.ZipFile(sys.argv[1]) as z:
    sys.exit(0 if any(needle in z.read(n) for n in z.namelist() if re.fullmatch(r'classes\d*\.dex', n)) else 1)
PY
  done
fi
echo "✓ 직전 릴리스와 같은 앱: $(basename "$new")"
