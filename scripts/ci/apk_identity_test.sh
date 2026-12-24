#!/usr/bin/env bash
# apk_identity.sh 시험 — 가짜 aapt2·apksigner 와 dex 하나짜리 zip 으로. 다르면 실패하고 값은 로그에 찍지 않는다.
set -uo pipefail
cd "$(dirname "$0")/../.."
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pickle-apk.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
FAILS=0

# 가짜 APK: zip 안의 id·cert·host 파일을 가짜 도구가 읽는다.
apk() { # 파일 applicationId 인증서 호스트 서버주소
  python3 -I - "$@" <<'PY'
import sys, zipfile
path, app, cert, host, url = sys.argv[1:]
with zipfile.ZipFile(path, 'w') as z:
    z.writestr('id', app); z.writestr('cert', cert); z.writestr('host', host)
    z.writestr('classes2.dex', b'x' + bytes([len(url)]) + url.encode() + b'\0')
PY
}
cat >"$tmp/aapt2" <<'SH'
#!/usr/bin/env bash
if [ "$2" = packagename ]; then unzip -p "$3" id; echo; else echo "  A: http://schemas.android.com/apk/res/android:host(0x01010028)=\"$(unzip -p "$5" host)\" (Raw: x)"; fi
SH
cat >"$tmp/apksigner" <<'SH'
#!/usr/bin/env bash
echo "Signer #1 certificate SHA-256 digest: $(unzip -p "$3" cert)"
SH
chmod +x "$tmp/aapt2" "$tmp/apksigner"

url=https://app.example.com
apk "$tmp/old.apk" com.example.app aa app.example.com "$url"
expect() { # 이름 기대코드 applicationId 인증서 호스트 새-서버주소 [기대 주소]
  apk "$tmp/new.apk" "$3" "$4" "$5" "$6"
  AAPT2="$tmp/aapt2" APKSIGNER="$tmp/apksigner" bash scripts/ci/apk_identity.sh "$tmp/old.apk" "$tmp/new.apk" "${7:-$url}" >"$tmp/out" 2>&1
  local rc=$?
  if [ "$rc" = "$2" ] && ! grep -q 'example' "$tmp/out"; then echo "ok   $1"; else
    echo "FAIL $1 — 종료 $rc (기대 $2)"; sed 's/^/     /' "$tmp/out"; FAILS=$((FAILS + 1))
  fi
}
expect '같으면 통과' 0 com.example.app aa app.example.com "$url"
expect '주소 끝 빗금·줄바꿈은 무시' 0 com.example.app aa app.example.com "$url" "$url/"$'\n'
expect 'applicationId 가 다르면 실패' 1 com.example.ap aa app.example.com "$url"
expect '서명이 다르면 실패' 1 com.example.app bb app.example.com "$url"
expect '호스트가 다르면 실패' 1 com.example.app aa app.example.co "$url"
expect '새 APK 의 주소가 다르면 실패' 1 com.example.app aa app.example.com "$url:8443"
expect '앞부분만 같은 기대 주소는 실패' 1 com.example.app aa app.example.com "$url" https://app.example.co

[ "$FAILS" = 0 ] || { echo "$FAILS 개 실패"; exit 1; }
echo "apk_identity 시험 통과"
