#!/bin/bash
# 공식 소스에서 iOS 용 libcrypto.a 를 만든다. Xcode 와 시스템의 perl·make 만 쓴다. Gradle 이 부른다.
#   build-libcrypto.sh <출력 루트>   →  <출력 루트>/<iossimulator-arm64|ios-arm64>/{lib/libcrypto.a,include/openssl}
# 판을 올릴 때는 VERSION 과 SHA256(릴리스의 .tar.gz.sha256)을 함께 바꾸고 :crypto:iosSimulatorArm64Test :vault:iosSimulatorArm64Test 를 돌린다.
set -euo pipefail
VERSION=3.5.10
SHA256=809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03

[ "$#" = 1 ] || { echo "쓰는 법: build-libcrypto.sh <출력 루트>" >&2; exit 2; }
mkdir -p "$1"
out=$(cd "$1" && pwd)

# 이 스크립트로 이미 만든 것이 있으면 다시 만들지 않는다(CI 캐시).
stamp="$out/built-by"
this=$(shasum -a 256 "${BASH_SOURCE[0]}" | cut -d' ' -f1)
if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$this" ] &&
  [ -f "$out/iossimulator-arm64/lib/libcrypto.a" ] && [ -f "$out/ios-arm64/lib/libcrypto.a" ]; then
  echo "libcrypto $VERSION: 이미 있다"
  exit 0
fi
rm -f "$stamp"

tarball="$out/openssl-$VERSION.tar.gz"
[ -f "$tarball" ] || curl -sSfL --retry 3 -o "$tarball" "https://github.com/openssl/openssl/releases/download/openssl-$VERSION/openssl-$VERSION.tar.gz"
echo "$SHA256  $tarball" | shasum -a 256 -c -

for target in iossimulator-arm64-xcrun:iossimulator-arm64:-mios-simulator-version-min=15.0 ios64-xcrun:ios-arm64:-miphoneos-version-min=15.0; do
  IFS=: read -r conf name min <<<"$target"
  work="$out/work-$name"
  rm -rf "$work" "${out:?}/$name"
  mkdir -p "$work" "$out/$name/lib" "$out/$name/include"
  tar -xzf "$tarball" -C "$work" --strip-components=1
  (cd "$work" && ./Configure "$conf" "$min" no-shared no-tests no-apps no-docs no-module no-engine no-legacy no-dso no-autoload-config >configure.log &&
    make -j"$(sysctl -n hw.ncpu)" build_generated libcrypto.a >build.log 2>&1) || { tail -40 "$work/build.log" >&2; exit 1; }
  cp "$work/libcrypto.a" "$out/$name/lib/"
  cp -R "$work/include/openssl" "$out/$name/include/"
  rm -rf "$work"
done
echo "$this" >"$stamp"
echo "libcrypto $VERSION: 만들었다"
