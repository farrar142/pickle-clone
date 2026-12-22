#!/usr/bin/env bash
# 운영 compose 검사 — `docker compose config` 가 통과하고, 바깥에 여는 포트가 127.0.0.1 하나뿐이며,
# .env.example 의 키가 명세(01 §11 + 02 §13) 목록과 같고 compose 가 쓰는 필수 키를 다 갖췄는지 본다.
#   bash scripts/ci/compose_check.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

# 1) .env.example 키 == 첫 조각 명세 §11 + 둘째 조각 명세 §13 의 키 목록
keys_in() { # keys_in <명세> <제목 정규식> <몇 번째 ``` 에서 멈추나>
  awk -v head="$2" -v end="$3" '$0 ~ head {f=1} f&&/^```$/{n++; if(n==end) exit} f&&/^[A-Z][A-Z0-9_]*=/{sub(/=.*/,""); print}' "$1"
}
first_keys="$(keys_in docs/spec/01-first-slice.md '^### `.env.example` 키 이름' 2)"
second_keys="$(keys_in docs/spec/02-autonomy.md '^## 13[.] ' 2)"
[ -n "$first_keys" ] && [ -n "$second_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
spec_keys="$(printf '%s\n%s\n' "$first_keys" "$second_keys" | sort -u)"
env_keys="$(sed -n 's/^\([A-Z][A-Z0-9_]*\)=.*/\1/p' .env.example | sort)"
[ -n "$spec_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
if [ "$spec_keys" != "$env_keys" ]; then
  echo "✗ .env.example 키가 명세와 다르다:" >&2
  diff <(echo "$spec_keys") <(echo "$env_keys") >&2 || true
  exit 1
fi
# 값은 키 이름만 — 비밀이 들어 있으면 안 된다(기본값 있는 키는 허용)
if grep -E '^[A-Z0-9_]+=.*[A-Za-z]{12,}' .env.example | grep -vE '^(COMPUTER_MEM_LIMIT|COMPUTER_IMAGE|TEST_DATABASE_URL)=' >/dev/null; then
  echo "✗ .env.example 에 값처럼 보이는 것이 있다" >&2
  exit 1
fi

# 가짜 가게는 운영에 올리지 않는다.
! grep -qiE 'dev-?shop' docker-compose.prod.yml || { echo "✗ 운영 compose 에 가짜 가게가 있다" >&2; exit 1; }

# 2) compose config(더미 값으로 보간). .env 는 임시 폴더에 만든다.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
sed -E 's/^([A-Z][A-Z0-9_]*)=$/\1=dummy/' .env.example | grep -E '^[A-Z]' >"$tmp/.env"
export APP_IMAGE=ghcr.io/example/app:test
cfg="$(docker compose -p pickle-clone -f docker-compose.prod.yml --project-directory "$tmp" --profile prefetch config --format json)"

# COMPUTER_IMAGE 가 비어도(없어도) 고정된 기본값으로 보간된다.
grep -v '^COMPUTER_IMAGE=' "$tmp/.env" >"$tmp/.env.new" && mv "$tmp/.env.new" "$tmp/.env"
docker compose -p pickle-clone -f docker-compose.prod.yml --project-directory "$tmp" --profile prefetch config --format json \
  | grep -qE '"image": "docker.io/onkernel/chromium-headless@sha256:[0-9a-f]{64}"' || { echo "✗ COMPUTER_IMAGE 기본값이 다이제스트로 고정돼 있지 않다" >&2; exit 1; }

# 3) 바깥에 여는 포트는 api 의 127.0.0.1 하나. docker.sock 은 launcher 만.
node -e '
const c = JSON.parse(process.argv[1]);
const fail = (m) => { console.error("✗ " + m); process.exit(1); };
const ports = Object.entries(c.services).flatMap(([n, s]) => (s.ports ?? []).map((p) => [n, p]));
if (ports.length !== 1) fail("바깥에 여는 포트가 하나가 아니다: " + JSON.stringify(ports));
const [name, p] = ports[0];
if (name !== "api" || p.host_ip !== "127.0.0.1" || p.target !== 8080) fail("포트는 api 의 127.0.0.1:…:8080 이어야 한다: " + JSON.stringify(ports));
const sock = Object.entries(c.services).filter(([, s]) => (s.volumes ?? []).some((v) => String(v.source).includes("docker.sock"))).map(([n]) => n);
if (sock.join() !== "launcher") fail("docker.sock 은 launcher 에만: " + sock);
const nets = c.services.worker.networks ?? {};
if (!("launcher" in nets)) fail("worker 는 launcher 네트워크에 있어야 한다");
if ("launcher" in (c.services.api.networks ?? {})) fail("api 는 launcher 네트워크에 없어야 한다");
' "$cfg"
echo "✓ compose 검사 통과"
