#!/usr/bin/env bash
# 운영 compose 검사 — `docker compose config` 가 통과하고, 바깥에 여는 포트가 127.0.0.1 하나뿐이며(직접 조작을 켜면 api·live 둘,
# 통화를 켜면 LiveKit 신호의 127.0.0.1 과 소리 포트 둘이 더해진다), 호스트 망은 coturn 뿐이고,
# .env.example 의 키가 명세(01 §11 + 02 §13 + 04 §11 + 06 §14 + 07 §16 + 08 §17 …, 21 §17) 목록과 같고 compose 가 쓰는 필수 키를 다 갖췄는지 본다.
# 비밀 보관은 네트워크 분리·서비스별 비밀값·노드 이미지 고정을 본다(03 §14).
#   bash scripts/ci/compose_check.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

# 1) .env.example 키 == 첫 조각 명세 §11 + 둘째 조각 명세 §13·넷째 조각 명세 §11·여섯째 조각 명세 §14·일곱째 조각 명세 §16·여덟째 조각 명세 §17·아홉째 조각 명세 §5·§7·열째 조각 명세 §12·열한째 조각 명세 §16·열넷째 조각 명세 §15·열다섯째 조각 명세 §3.2·§6·열여섯째 조각 명세 §10 ·열일곱째 조각 명세 §9·열여덟째 조각 명세 §4·§9·스물한째 조각 명세 §17·명세 25 + 작업 엔진 설계의 키 목록
keys_in() { # keys_in <명세> <제목 정규식> <몇 번째 ``` 에서 멈추나>
  awk -v head="$2" -v end="$3" '$0 ~ head {f=1} f&&/^```$/{n++; if(n==end) exit} f&&/^[A-Z][A-Z0-9_]*=/{sub(/=.*/,""); print}' "$1"
}
first_keys="$(keys_in docs/spec/01-first-slice.md '^### `.env.example` 키 이름' 2)"
second_keys="$(keys_in docs/spec/02-autonomy.md '^## 13[.] ' 2)"
# 넷째 조각 §11 은 표다: 표 안의 `키` 를 모은다.
fourth_keys="$(awk '/^## 11[.] /{f=1;next} f&&/^## /{exit} f&&/^\|/' docs/spec/04-live-view.md | grep -oE '`[A-Z][A-Z0-9_]+`' | tr -d '`')"
# 여섯째 조각 §14 의 표: 첫 칸의 키만(값 칸에는 다른 조각의 키도 나온다).
sixth_keys="$(awk '/^## 14[.] /{f=1;next} f&&/^## /{exit} f&&/^\| `/' docs/spec/06-proactive.md | sed -n 's/^| `\([A-Z][A-Z0-9_]*\)` |.*/\1/p')"
seventh_keys="$(awk '/^## 16[.] /{f=1;next} f&&/^## /{exit} f&&/^\| `/' docs/spec/07-calls.md | sed -n 's/^| `\([A-Z][A-Z0-9_]*\)` |.*/\1/p')"
eighth_keys="$(awk '/^## 17[.] /{f=1;next} f&&/^## /{exit} f&&/^\| `/' docs/spec/08-my-pc.md | sed -n 's/^| `\([A-Z][A-Z0-9_]*\)` |.*/\1/p')"
# 아홉째 조각의 로그인·메일 키. `MAIL_DAILY_CAP` 은 §5 에 있어 문서 전체에서 모은다.
ninth_keys="$(grep -oE '\b(MAIL_[A-Z_]+|PASSWORD_SIGNUP_INVITE|LOGIN_METHODS|OIDC_PROVIDERS)' docs/spec/09-login.md | sort -u)"
tenth_keys="$(grep -oE '\bPC_ENABLED\b' docs/spec/10-computer-use.md | sort -u)"
[ -n "$first_keys" ] && [ -n "$tenth_keys" ] && [ -n "$second_keys" ] && [ -n "$fourth_keys" ] && [ -n "$sixth_keys" ] && [ -n "$seventh_keys" ] && [ -n "$eighth_keys" ] && [ -n "$ninth_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
eleventh_keys="$(grep -oE '\bAUTOMATIONS_[A-Z_]+' docs/spec/11-automations.md | sort -u)"
[ -n "$eleventh_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
thirteenth_keys="$(grep -oE '\bIOS_[A-Z_]+' docs/spec/13-multiplatform.md | sort -u)"
[ -n "$thirteenth_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
# 열다섯째 조각의 번호 연락처 키.
fifteenth_keys="$(grep -oE '\b(ATTACHMENT|PHONEBOOK)_[A-Z_]+' docs/spec/15-attach-dictation-phonebook.md | sort -u)"
[ -n "$fifteenth_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
# 열넷째 조각 §15 의 표: 첫 칸의 `PHONE_*` 키와 `_KEY` 처럼 줄여 적은 짝.
fourteenth_keys="$(awk '/^## 15[.] /{f=1;next} f&&/^## /{exit} f&&/^\| `/' docs/spec/14-real-phone.md | cut -d'|' -f2 | grep -oE 'PHONE_[A-Z_]+')"
[ -n "$fourteenth_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
sixteenth_keys="$(grep -oE '\b(FEEDBACK|ACCOUNT_DELETION)_[A-Z_]+' docs/spec/16-basics.md | sort -u)"
[ -n "$sixteenth_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
seventeenth_keys="$(grep -oE '\bSMS_[A-Z_]+' docs/spec/17-phone-identity.md | sort -u)"
[ -n "$seventeenth_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
# 열여덟째 조각의 그림·읽기 제공자와 MCP 키.
eighteenth_keys="$(grep -oE '\b(IMAGE_(PROVIDER|API_KEY)|MEDIA_READER_(PROVIDER|API_KEY)|MCP_(SERVERS_FILE|ALLOW_HOSTS))' docs/spec/18-remaining.md | sort -u)"
[ -n "$eighteenth_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
# 열아홉째 조각의 사용자 MCP 키.
nineteenth_keys="$(grep -oE '\bMCP_USER_(SERVERS|ALLOW_HOSTS)' docs/spec/19-look-widget.md | sort -u)"
[ -n "$nineteenth_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
# 명세 21 §3 의 사용량 한도 키.
usage_keys="$(grep -oE '\bUSAGE_[A-Z_]+' docs/spec/21-match-original.md | sort -u)"
[ -n "$usage_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
# 명세 21 §16.18 의 취소표 지켜보기 키.
seat_keys="$(grep -oE '\bSEAT_WATCH_[A-Z_]*SECONDS' docs/spec/21-match-original.md | sort -u)"
[ -n "$seat_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
# 스물한째 조각 §17 환경값 표: 첫 칸의 키.
match_keys="$(awk '/^## 17[.] /{f=1;next} f&&/^## /{exit} f&&/^\| `/' docs/spec/21-match-original.md | sed -n 's/^| `\([A-Z][A-Z0-9_]*\)` |.*/\1/p')"
[ -n "$match_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
# 명세 25 의 서비스 목록 키.
catalog_keys="$(grep -oE '\bCONNECT_CATALOG_(FILE|ICONS_DIR)' docs/spec/25-connect-catalog.md | sort -u)"
[ -n "$catalog_keys" ] || { echo "명세에서 키 목록을 못 읽었다" >&2; exit 1; }
spec_keys="$(printf '%s\n' "$first_keys" "$second_keys" "$fourth_keys" "$sixth_keys" "$seventh_keys" "$eighth_keys" "$ninth_keys" "$tenth_keys" "$eleventh_keys" "$thirteenth_keys" "$fourteenth_keys" "$fifteenth_keys" "$sixteenth_keys" "$seventeenth_keys" "$eighteenth_keys" "$nineteenth_keys" "$usage_keys" "$seat_keys" "$match_keys" "$catalog_keys" | sort -u)"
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

# 가짜 Google 도 운영에 올리지 않는다.
! grep -qiE 'dev-?google|DEV_GOOGLE' docker-compose.prod.yml || { echo "✗ 운영 compose 에 가짜 Google 이 있다" >&2; exit 1; }

# 가짜 IMAP 도, 평문 접속을 켜는 키도 운영에 올리지 않는다.
! grep -qiE 'dev-?imap|DEV_IMAP' docker-compose.prod.yml || { echo "✗ 운영 compose 에 가짜 IMAP 이 있다" >&2; exit 1; }

# 가짜 MCP 도 운영에 올리지 않는다.
! grep -qiE 'dev-?mcp|DEV_MCP' docker-compose.prod.yml || { echo "✗ 운영 compose 에 가짜 MCP 가 있다" >&2; exit 1; }

# 평문 http 사이트 허용은 스테이징 env 에만 둔다.
! grep -q 'VAULT_ALLOW_HTTP_HOSTS' docker-compose.prod.yml || { echo "✗ 운영 compose 에 VAULT_ALLOW_HTTP_HOSTS 가 있다" >&2; exit 1; }

# 개발용 앱 스킴은 운영 compose 에서 켜지 않는다.
! grep -q 'IOS_DEV_APP_SCHEME' docker-compose.prod.yml docker-compose.live.yml docker-compose.voice.yml || { echo "✗ 운영 compose 에 IOS_DEV_APP_SCHEME 이 있다" >&2; exit 1; }

# 2) compose config(더미 값으로 보간). .env 는 임시 폴더에 만든다.
# 파일 경로 키는 더미로 채우면 이름 붙은 볼륨이 된다.
export MCP_SERVERS_FILE=/dev/null CONNECT_CATALOG_FILE=/dev/null CONNECT_CATALOG_ICONS_DIR=/dev/null
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
sed -E 's/^([A-Z][A-Z0-9_]*)=$/\1=dummy/' .env.example | grep -E '^[A-Z]' >"$tmp/.env"
# 서비스별 env 파일. 어느 컨테이너에 무엇이 들어갔는지 알아보게 값은 「파일 이름의 표지」다.
env_file() { # env_file <이름> <키…>
  local name="$1"
  shift
  printf "%s=marker-$name\n" "$@" >"$tmp/$name"
}
env_file .env.minio MINIO_KMS_SECRET_KEY
env_file .env.vault-node CREDENTIAL_ENCLAVE_LOG_ACCESS_KEY_ID CREDENTIAL_ENCLAVE_LOG_SECRET_ACCESS_KEY
env_file .env.vault-gate VAULT_GATE_API_TOKEN VAULT_GATE_WORKER_TOKEN
env_file .env.vault-api VAULT_GATE_API_TOKEN VAULT_LOG_READ_ACCESS_KEY VAULT_LOG_READ_SECRET_KEY
env_file .env.vault-worker VAULT_GATE_WORKER_TOKEN
env_file .env.claude-bridge CLAUDE_CODE_OAUTH_TOKEN

export APP_IMAGE=ghcr.io/example/app:test
cfg="$(docker compose -p pickle-clone -f docker-compose.prod.yml --project-directory "$tmp" --profile prefetch --profile setup --profile claude-bridge config --format json)"

# COMPUTER_IMAGE 가 비어도(없어도) 고정된 기본값으로 보간된다.
grep -v '^COMPUTER_IMAGE=' "$tmp/.env" >"$tmp/.env.new" && mv "$tmp/.env.new" "$tmp/.env"
docker compose -p pickle-clone -f docker-compose.prod.yml --project-directory "$tmp" --profile prefetch config --format json \
  | grep -qF "\"image\": \"$(cat computer-image/image)\"" || { echo "✗ COMPUTER_IMAGE 기본값이 computer-image/image 와 다르다" >&2; exit 1; }
grep -qE '^ghcr\.io/[a-z0-9._/-]+@sha256:[0-9a-f]{64}$' computer-image/image || { echo "✗ computer-image/image 가 다이제스트로 고정돼 있지 않다" >&2; exit 1; }
grep -qF "COMPUTER_IMAGE:-$(cat computer-image/image)}" compose.yaml || { echo "✗ 개발 compose 의 컴퓨터 이미지가 computer-image/image 와 다르다" >&2; exit 1; }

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

const bridged = Object.entries(c.services).filter(([, s]) => "claude-bridge" in (s.networks ?? {})).map(([n]) => n).sort();
if (bridged.join() !== "claude-bridge,worker") fail("claude-bridge 네트워크에는 claude-bridge 와 worker 만: " + bridged);
const bridge = c.services["claude-bridge"];
if (Object.keys(bridge.networks).join() !== "claude-bridge" || bridge.volumes) fail("claude-bridge 는 제 네트워크에만 있고 볼륨이 없어야 한다");
if (bridge.build || bridge.image !== process.argv[3] + "-bridge") fail("claude-bridge 는 release 가 올린 같은 커밋의 이미지를 받기만 한다: " + bridge.image);
const extra = Object.keys(bridge.environment).filter((k) => !/^(MODEL_BRIDGE_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|BRIDGE_[A-Z_]+)$/.test(k));
if (extra.length) fail("claude-bridge 가 받으면 안 되는 값: " + extra);

const members = Object.entries(c.services).filter(([, s]) => "vault-node" in (s.networks ?? {})).map(([n]) => n).sort();
if (members.join() !== "vault-gate,vault-node") fail("vault-node 네트워크에는 vault-gate 와 vault-node 만: " + members);
if (c.networks["vault-node"]?.internal !== true) fail("vault-node 네트워크는 internal 이어야 한다");
const node = c.services["vault-node"];
if (Object.keys(node.networks).sort().join() !== "vault-node,vault-out" || node.network_mode) fail("vault-node 는 노드 네트워크와 바깥으로 나가는 네트워크에만 있어야 한다");
const out = Object.entries(c.services).filter(([, s]) => "vault-out" in (s.networks ?? {})).map(([n]) => n);
if (out.join() !== "vault-node") fail("vault-out 네트워크에는 vault-node 만: " + out);
if (c.networks["vault-out"]?.internal === true) fail("노드가 바깥에 닿아야 한다");
if (node.image !== process.argv[2]) fail("vault-node 이미지가 deploy/vault-node/image 와 다르다");

// 비밀값의 표지가 정해진 서비스 밖에 있으면 안 된다.
const owners = {
  "marker-.env.minio": ["minio"],
  "marker-.env.vault-node": ["vault-node", "vault-setup"],
  "marker-.env.vault-gate": ["vault-gate"],
  "marker-.env.vault-api": ["api", "vault-setup"],
  "marker-.env.vault-worker": ["worker"],
  "marker-.env.claude-bridge": ["claude-bridge"],
};
for (const [marker, allowed] of Object.entries(owners)) {
  const got = Object.entries(c.services).filter(([, s]) => Object.values(s.environment ?? {}).includes(marker)).map(([n]) => n).sort();
  if (got.join() !== [...allowed].sort().join()) fail(marker + " 를 받는 서비스가 다르다: " + got);
}
' "$cfg" "$(cat deploy/vault-node/image)" "$APP_IMAGE"
grep -qF "image: $(cat deploy/vault-node/image)" compose.yaml || { echo "✗ 개발 compose 의 vault-node 이미지가 deploy/vault-node/image 와 다르다" >&2; exit 1; }
grep -qF 'tags: ghcr.io/${{ github.repository }}:${{ github.sha }}-bridge' .github/workflows/release.yml || { echo "✗ release 가 다리 이미지를 올리지 않는다" >&2; exit 1; }
grep -qF 'tags: ghcr.io/${{ github.repository }}:${{ github.sha }}-voice' .github/workflows/release.yml || { echo "✗ release 가 음성 에이전트 이미지를 올리지 않는다" >&2; exit 1; }
grep -qF 'tags: ghcr.io/${{ github.repository }}:${{ github.sha }}-extractor' .github/workflows/release.yml || { echo "✗ release 가 풀이기 이미지를 올리지 않는다" >&2; exit 1; }
grep -qF 'needs: [reuse, check, image, bridge-image, voice-image, extractor-image, sip-image]' .github/workflows/release.yml || { echo "✗ 승격이 다리·음성·풀이기·livekit-sip 이미지를 기다리지 않는다" >&2; exit 1; }
grep -qF "needs.sip-image.result == 'success'" .github/workflows/release.yml || { echo "✗ 승격이 livekit-sip 이미지의 성공을 보지 않는다" >&2; exit 1; }
# livekit-sip 은 deploy/livekit-sip 에서 지은 이미지다. 태그는 그 입력의 해시라 compose 두 곳이 함께 바뀌어야 한다.
sip_image="$(bash scripts/ci/sip_image.sh)"
for f in docker-compose.voice.yml docker-compose.staging.yml; do
  grep -qxF "    image: $sip_image" "$f" || { echo "✗ $f 의 livekit-sip 이미지가 $sip_image 가 아니다" >&2; exit 1; }
done
# 연습용 메일함(profile mail)은 화면만 이 컴퓨터에 연다.
docker compose -p pickle-clone -f docker-compose.prod.yml --project-directory "$tmp" --profile mail config --format json \
  | node -e 'const c = JSON.parse(require("fs").readFileSync(0, "utf8")); const p = c.services.mailpit.ports; if (p.length !== 1 || p[0].host_ip !== "127.0.0.1" || p[0].target !== 8025) { console.error("✗ mailpit 은 127.0.0.1:8025 만 연다: " + JSON.stringify(p)); process.exit(1); }'

# 4) 직접 조작(docker-compose.live.yml). coturn 은 호스트 네트워크라 포트 검사에 안 잡히므로 설정을 만들어 따로 본다.
sed -E 's/^([A-Z][A-Z0-9_]*)=$/\1=dummy/' .env.example | grep -E '^[A-Z]' >"$tmp/.env"
live_cfg="$(docker compose -p pickle-clone -f docker-compose.prod.yml -f docker-compose.live.yml --project-directory "$tmp" --profile prefetch --profile setup --profile claude-bridge config --format json)"
# coturn 의 시작 스크립트를 가짜 turnserver 로 돌려 설정 파일을 만든다(config 출력의 $$ 는 $ 다).
mkdir "$tmp/bin"
printf '#!/bin/sh\n' >"$tmp/bin/turnserver"
chmod +x "$tmp/bin/turnserver"
node -e 'process.stdout.write(JSON.parse(process.argv[1]).services.coturn.entrypoint[2].replaceAll("$$", "$"))' "$live_cfg" >"$tmp/coturn.sh"
LIVE_TURN_IP=192.0.2.5 LIVE_TURN_SECRET=marker-turn LIVE_TURN_PEER_POOL=10.240.0.0/16 TURN_CONF="$tmp/turn.conf" PATH="$tmp/bin:$PATH" sh "$tmp/coturn.sh"
relay="$(sed -n 's/^relay=\([0-9:]*\)$/\1/p' deploy/live-firewall.sh)"
node -e '
const c = JSON.parse(process.argv[1]);
const fail = (m) => { console.error("✗ " + m); process.exit(1); };
const s = c.services;

const ports = Object.entries(s).flatMap(([n, v]) => (v.ports ?? []).map((p) => `${n} ${p.host_ip}:${p.target}`)).sort();
if (ports.join() !== "api 127.0.0.1:8080,live 127.0.0.1:8080") fail("live 를 켜면 바깥에 여는 포트는 api·live 의 127.0.0.1 둘이어야 한다: " + ports);
if (s.coturn.network_mode !== "host" || s.coturn.ports) fail("coturn 은 호스트 네트워크에서 돈다");

const members = (net) => Object.entries(s).filter(([, v]) => net in (v.networks ?? {})).map(([n]) => n).sort().join();
if (c.networks.live?.internal !== true) fail("live 네트워크는 internal 이어야 한다");
if (members("live") !== "api,live,redis") fail("live 네트워크에는 api·live·redis 만: " + members("live"));
if (members("live-edge") !== "live") fail("live-edge 네트워크에는 live 만: " + members("live-edge"));
if (Object.keys(s.live.networks).sort().join() !== "live,live-edge") fail("live 는 제 두 네트워크에만 있어야 한다");
const keys = Object.keys(s.live.environment).sort().join();
if (keys !== "COMPUTER_NETWORK_SUBNET_POOL,LIVE_API_URL,LIVE_INTERNAL_TOKEN,LIVE_PUBLIC_URL,LIVE_REDIS_URL") fail("live 가 받는 env 키가 다르다: " + keys);
if (s.live.volumes || s.live.env_file) fail("live 는 볼륨·env_file 이 없어야 한다");
const sock = Object.entries(s).filter(([, v]) => (v.volumes ?? []).some((x) => String(x.source).includes("docker.sock"))).map(([n]) => n);
if (sock.join() !== "launcher") fail("docker.sock 은 launcher 에만: " + sock);
if (s.launcher.environment.LAUNCHER_LIVE_CONTAINER !== s.live.container_name) fail("launcher 가 붙일 이름이 live 컨테이너 이름과 다르다");

if (s.live.environment.COMPUTER_NETWORK_SUBNET_POOL !== s.coturn.environment.LIVE_TURN_PEER_POOL) fail("live 와 coturn 의 작업 풀이 다르다");
const redis = s.redis.command.join(" ");
if (!redis.includes("--requirepass ")) fail("live 를 켜면 Redis 기본 계정에 비밀번호가 있어야 한다");
const acl = redis.slice(redis.indexOf("--user live "));
if (!acl.endsWith("-@all +get +exists +subscribe +unsubscribe +ping") || !acl.includes("%R~live:lease:*") || acl.includes(" ~")) fail("Redis 의 live 계정은 읽기·구독만: " + acl);
for (const n of ["api", "worker"]) if (!s[n].environment.REDIS_URL.startsWith("redis://default:")) fail(n + " 가 Redis 비밀번호를 쓰지 않는다");

const conf = require("fs").readFileSync(process.argv[2], "utf8").split("\n");
const val = (k) => conf.find((l) => l.startsWith(k + "="))?.slice(k.length + 1);
for (const l of ["use-auth-secret", "static-auth-secret=marker-turn", "no-tcp-relay", "no-multicast-peers",
  "denied-peer-ip=0.0.0.0-255.255.255.255", "denied-peer-ip=::-ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"])
  if (!conf.includes(l)) fail("coturn 설정에 없다: " + l);
const allowed = conf.filter((l) => l.startsWith("allowed-peer-ip="));
const want = Array.from({ length: 256 }, (_, i) => `allowed-peer-ip=10.240.${i}.2-10.240.${i}.254`);
if (allowed.join() !== want.join()) fail("coturn 이 허용하는 피어는 작업 풀의 /24 마다 .2-.254 여야 한다");
const total = Number(val("total-quota")), user = Number(val("user-quota")), bps = Number(val("max-bps"));
if (!(total > 0 && user > 0 && user <= total && bps > 0 && Number(val("bps-capacity")) >= bps * total)) fail("coturn 쿼터: bps-capacity ≥ max-bps × total-quota 여야 한다");
if (val("min-port") + ":" + val("max-port") !== process.argv[3]) fail("relay 포트 범위가 deploy/live-firewall.sh 와 다르다: " + process.argv[3]);
' "$live_cfg" "$tmp/turn.conf" "$relay"
# 5) 통화(docker-compose.voice.yml). 회선을 정하지 않은 운영 겹침은 연습 전화이고, .env 에 개발용 값을 적어도 개발용 길이 닫혀 있다.
cp "$tmp/.env" "$tmp/.env.base"
printf '%s\n' PHONE_LINE= PHONE_FAKE_ALLOW=1 PHONE_STUB_ALLOW=1 PHONE_STUB_TOKEN=marker-stub DEV_VOICE_ALLOW=1 LIVEKIT_API_KEY=marker-lk LIVEKIT_API_SECRET=marker-lk \
  LIVE_REDIS_ADMIN_PASSWORD=adminpw LIVEKIT_URL= LIVEKIT_BIND_IP= LIVEKIT_BIND_PORT= LIVEKIT_UDP_PORT= LIVEKIT_TCP_PORT= LIVEKIT_NODE_IP= PHONE_SIP_RTP_PORTS= >>"$tmp/.env"
voice_cfg() { docker compose -p pickle-clone -f docker-compose.prod.yml "$@" -f docker-compose.voice.yml --project-directory "$tmp" --profile prefetch --profile setup --profile claude-bridge config --format json; }
plain_cfg="$(LIVE_PUBLIC_URL= voice_cfg)"
both_cfg="$(voice_cfg -f docker-compose.live.yml)"
node -e '
const fail = (m) => { console.error("✗ " + m); process.exit(1); };
const [plain, both] = process.argv.slice(1, 3).map((v) => JSON.parse(v).services);
for (const [s, extra, redis] of [[plain, [], "redis://redis:6379"], [both, ["live 127.0.0.1:8080/tcp"], "redis://default:adminpw@redis:6379"]]) {
  const ports = Object.entries(s).flatMap(([n, v]) => (v.ports ?? []).map((p) => `${n} ${p.host_ip ?? "*"}:${p.target}/${p.protocol}`)).sort();
  const want = ["api 127.0.0.1:8080/tcp", "livekit *:7881/tcp", "livekit *:7882/udp", "livekit 127.0.0.1:7880/tcp", ...extra].sort();
  if (ports.join() !== want.join()) fail("통화를 켠 운영의 공개 포트가 다르다: " + ports);
  for (const p of s.livekit.ports) if (p.target !== 7880 && String(p.published) !== String(p.target)) fail("소리 포트는 안팎이 같아야 한다");
  const host = Object.entries(s).filter(([, v]) => v.network_mode === "host").map(([n]) => n);
  if (host.some((n) => n !== "coturn")) fail("호스트 망은 coturn 뿐이어야 한다: " + host);
  for (const n of ["api", "worker", "voice"]) {
    const e = s[n].environment;
    if (e.PHONE_LINE !== "practice") fail(`회선을 정하지 않은 운영 ${n} 의 PHONE_LINE 은 practice 여야 한다`);
    for (const k of ["PHONE_STUB_ALLOW", "PHONE_STUB_TOKEN", "PHONE_FAKE_ALLOW", "DEV_VOICE_ALLOW"]) if (e[k] !== "") fail(`운영 ${n} 의 ${k} 는 비어야 한다`);
  }
  for (const n of ["api", "voice"]) if (s[n].environment.LIVEKIT_API_SECRET !== "marker-lk") fail(n + " 에 LiveKit 키가 없다");
  if (s.worker.environment.LIVEKIT_API_KEY === "marker-lk" || s.worker.environment.LIVEKIT_API_SECRET === "marker-lk") fail("worker 는 LiveKit 키를 받지 않는다");
  for (const n of ["api", "worker"]) for (const d of ["livekit", "voice"]) if (!s[n].depends_on[d]) fail(`${n} 가 ${d} 에 걸려 있지 않다`);
  if (s.voice.environment.REDIS_URL !== redis) fail("voice 의 REDIS_URL 이 다르다: " + s.voice.environment.REDIS_URL);
  if (s.voice.image !== process.argv[3] + "-voice" || s.voice.build) fail("voice 는 release 가 올린 같은 커밋의 이미지를 받기만 한다");
  // voice 의 볼륨은 만든 연락처 키를 두는 appkeys 하나뿐이다(21 §16.16).
  if ((s.voice.volumes ?? []).map((v) => v.source + ":" + v.target).join() !== "appkeys:/var/lib/pickle-keys" || !("claude-bridge" in s.voice.networks)) fail("voice 는 appkeys 볼륨만 두고 모델 다리에 닿아야 한다");
}
' "$plain_cfg" "$both_cfg" "$APP_IMAGE"

# 실제 전화(sip 프로필): 켠 때만 뜨고, 밖에는 음성 범위만 연다.
printf 'PHONE_SIP_RTP_PORTS=10000-10001\n' >>"$tmp/.env"
sip_cfg="$(LIVE_PUBLIC_URL= voice_cfg --profile sip)"
node -e '
const fail = (m) => { console.error("✗ " + m); process.exit(1); };
const [plain, sip] = process.argv.slice(1).map((v) => JSON.parse(v).services);
for (const n of ["livekit-sip", "livekit-redis"]) if (plain[n] || !sip[n]) fail(n + " 는 sip 프로필을 켠 때만 뜬다");
if (sip["livekit-redis"].ports) fail("livekit-redis 는 포트를 열지 않는다");
const ports = (s) => (s["livekit-sip"].ports ?? []).map((p) => `${p.target}/${p.protocol}`).sort().join();
if (ports(sip) !== "10000/udp,10001/udp") fail("livekit-sip 은 음성 범위만 연다: " + ports(sip));
' "$plain_cfg" "$sip_cfg"

# livekit-sip 의 로그 거르개: 응답을 놓친 발신(info 로 온다)은 남기고 번호는 지운다. 그 밖의 info 는 버린다.
filter="$(sed -n "s/.*exec livekit-sip > >(sed -u -E '\(.*\)') 2>&1$/\1/p" docker-compose.voice.yml)"
[ -n "$filter" ] || { echo "✗ livekit-sip 의 로그 거르개를 못 찾았다" >&2; exit 1; }
kept="$(printf 't\tINFO\tsip\tSIP call ok\nt\tINFO\tsip\tSIP invite failed\t{"toUser": "0200000486", "error": "transaction failed to complete (0 intermediate responses)"}\n' | sed -u -E "$filter")"
[ "$kept" = "$(printf 't\tINFO\tsip\tSIP invite failed\t{"toUser": "***", "error": "transaction failed to complete (0 intermediate responses)"}')" ] || { echo "✗ livekit-sip 로그에 놓친 응답의 줄이 남지 않거나 번호가 남는다: $kept" >&2; exit 1; }

# 스테이징 겹침도 해석되고, 넘겨받기 시간은 api 와 worker 가 같다(env 에 없으면 겹침 파일의 기본값).
grep -vE '^(ACCOUNT_DELETION_|TAKEOVER_|PHONE_|DEV_VOICE_|DEV_CLOCK_|LIVEKIT_(API_|BIND_|UDP_|TCP_|NODE_))' "$tmp/.env.base" >"$tmp/.env"
# `.env` 에 업체 값이 있어도 스테이징의 전화는 가짜 상대로만 간다.
printf '%s\n' PHONE_LINE=sip PHONE_CARRIER=koreaaitel PHONE_SIP_HOST=carrier.example.com PHONE_SIP_PASSWORD=marker-sip PHONE_SIP_PUBLIC_IP=192.0.2.9 >>"$tmp/.env"
staging_cfg="$(LIVE_BIND_IP=127.0.0.1 docker compose -p pickle-staging -f docker-compose.prod.yml -f docker-compose.live.yml -f docker-compose.voice.yml -f docker-compose.staging.yml --project-directory "$tmp" config --format json)"
node -e '
const s = JSON.parse(process.argv[1]).services;
const fail = (m) => { console.error("✗ " + m); process.exit(1); };
for (const [n, v] of Object.entries(s)) if (v.build) fail(`스테이징 ${n} 는 build 없이 image 만 받는다(호스트에서 빌드하지 않는다)`);
if (s["fake-carrier"].image !== process.env.APP_IMAGE + "-carrier") fail("가짜 상대는 release 가 올린 같은 커밋의 이미지를 받는다: " + s["fake-carrier"].image);
if (!s.worker.environment.LIVE_PUBLIC_URL) fail("스테이징 worker 에 LIVE_PUBLIC_URL 이 없다");
for (const k of ["TAKEOVER_HOLD_SECONDS", "TAKEOVER_DRIVE_SECONDS"])
  if (!s.api.environment[k] || s.api.environment[k] !== s.worker.environment[k]) fail("스테이징 api 와 worker 의 " + k + " 가 다르다");
const phone = { PHONE_LINE: "sip", PHONE_CARRIER: "fake", PHONE_FAKE_ALLOW: "1", PHONE_SIP_HOST: "fake-carrier", PHONE_SIP_PASSWORD: "fake-secret", DEV_CLOCK_ALLOW: "1" };
for (const n of ["api", "worker", "voice"]) for (const [k, v] of Object.entries(phone)) if (s[n].environment[k] !== v) fail(`스테이징 ${n} 의 ${k} 가 다르다`);
if (s.livekit.environment.SIP_LINE !== "sip") fail("스테이징 livekit 이 SIP 를 켜지 않는다");
// 가짜 상대의 SIP 길은 바깥으로 나가는 길이 없는 망에만 있고 포트를 열지 않는다.
for (const n of ["livekit-sip", "livekit-redis", "fake-carrier"]) {
  if (!s[n] || Object.keys(s[n].networks).join() !== "fake-phone") fail(`스테이징 ${n} 는 fake-phone 망에만 있어야 한다`);
  if (s[n].ports || s[n].network_mode) fail(`스테이징 ${n} 는 포트를 열지 않는다`);
}
if (JSON.parse(process.argv[1]).networks["fake-phone"].internal !== true) fail("fake-phone 망은 internal 이어야 한다");
if (!s.worker.depends_on["livekit-sip"] || !s["livekit-sip"].depends_on["fake-carrier"]) fail("스테이징 worker 가 가짜 상대에 걸려 있지 않다");
for (const n of ["api", "voice"]) if (!s.livekit.environment.LIVEKIT_KEYS.endsWith(": " + s[n].environment.LIVEKIT_API_SECRET)) fail(`스테이징 ${n} 와 livekit 의 키가 다르다`);
if (!s.livekit.environment.LIVEKIT_NODE_IP) fail("스테이징 livekit 에 광고할 주소가 없다");
const audio = s.livekit.ports.filter((p) => p.target !== 7880);
if (audio.length !== 2 || audio.some((p) => String(p.published) !== String(p.target) || String(p.target) !== s.livekit.environment[p.protocol === "udp" ? "LIVEKIT_UDP_PORT" : "LIVEKIT_TCP_PORT"])) fail("스테이징 소리 포트는 안팎과 설정이 같아야 한다");
for (const n of ["api", "worker"]) for (const d of ["livekit", "voice"]) if (!s[n].depends_on[d]) fail(`스테이징 ${n} 가 ${d} 에 걸려 있지 않다`);
for (const n of ["api", "worker", "voice"]) if (s[n].environment.ANTHROPIC_BASE_URL !== "http://dev-llm:8092/v1") fail(`스테이징 ${n} 의 모델 주소가 가짜 모델이 아니다`);
for (const n of ["worker", "voice"]) {
  if (!s[n].depends_on["dev-llm"]) fail(`스테이징 ${n} 가 dev-llm 에 걸려 있지 않다`);
}
// 이메일 가입·로그인: 메일은 안의 메일함으로만 가고, 메일함은 스테이징 바인드 주소에만 연다.
const mail = { LOGIN_METHODS: "oidc,password", MAIL_PRESET: "custom", MAIL_HOST: "mailpit", MAIL_PORT: "1025", MAIL_TLS: "none", MAIL_USER: "", MAIL_PASSWORD: "" };
for (const [k, v] of Object.entries(mail)) if (s.api.environment[k] !== v) fail(`스테이징 api 의 ${k} 가 다르다`);
if (!s.api.depends_on.mailpit) fail("스테이징 api 가 mailpit 에 걸려 있지 않다");
const box = s.mailpit?.ports ?? [];
if (box.length !== 1 || box[0].host_ip !== "127.0.0.1" || String(box[0].published) !== "55408" || box[0].target !== 8025) fail("스테이징 mailpit 은 바인드 주소의 55408 만 연다: " + JSON.stringify(box));
const published = Object.values(s).flatMap((v) => (v.ports ?? []).map((p) => `${p.published}/${p.protocol}`));
if (new Set(published).size !== published.length) fail("스테이징의 여는 포트가 겹친다: " + published.sort());
' "$staging_cfg"
# 스테이징은 계정 삭제를 켠다(docs/staging.md): api·worker 는 장부 버킷을 만든 뒤에 뜬다. 운영은 그대로 꺼져 있다.
node -e '
const [prod, staging] = process.argv.slice(1).map((v) => JSON.parse(v).services);
const fail = (m) => { console.error("✗ " + m); process.exit(1); };
for (const n of ["api", "worker"]) {
  const e = staging[n].environment;
  if (e.ACCOUNT_DELETION_ENABLED !== "1" || !e.ACCOUNT_DELETION_BUCKET || e.ACCOUNT_DELETION_BUCKET !== staging["deletion-ledger"]?.environment.ACCOUNT_DELETION_BUCKET) fail(`스테이징 ${n} 의 계정 삭제 설정이 다르다`);
  if (staging[n].depends_on["deletion-ledger"]?.condition !== "service_completed_successfully") fail(`스테이징 ${n} 는 장부 버킷을 만든 뒤에 뜬다`);
  if (prod[n].environment.ACCOUNT_DELETION_ENABLED === "1" || prod[n].depends_on["deletion-ledger"]) fail(`운영 ${n} 의 계정 삭제가 달라졌다`);
}
if (staging["deletion-ledger"].image !== staging.minio.image || staging["deletion-ledger"].restart !== "no" || prod["deletion-ledger"]) fail("장부 버킷은 스테이징에서만 MinIO 이미지로 한 번 만든다");
' "$cfg" "$staging_cfg"
# 확인 스크립트는 당긴 브리핑의 날씨 줄을 본다(명세 22 §14): `.env` 에 날씨 값이 없는 스테이징은 api·worker 가 스텁 날씨다.
node -e '
const s = JSON.parse(process.argv[1]).services;
for (const n of ["api", "worker"]) if (s[n].environment.WEATHER_PROVIDER !== "stub" || s[n].environment.STUB_ALLOW !== "1") { console.error(`✗ 스테이징 ${n} 의 날씨가 스텁이 아니다`); process.exit(1); }
' "$(WEATHER_PROVIDER= STUB_ALLOW= LIVE_BIND_IP=127.0.0.1 docker compose -p pickle-staging -f docker-compose.prod.yml -f docker-compose.live.yml -f docker-compose.voice.yml -f docker-compose.staging.yml --project-directory "$tmp" config --format json)"
# 스테이징의 리뷰용 「진짜 모델」(docs/staging.md): 내부 토큰이 없으면 가짜 모델뿐이고, 넣으면 다리를 가리키되 구독 토큰은 다리만 받는다.
printf 'CLAUDE_CODE_OAUTH_TOKEN=marker-oauth\n' >"$tmp/.env.claude-bridge.on"
cp "$tmp/.env.claude-bridge" "$tmp/.env.claude-bridge.off" 2>/dev/null || :
cp "$tmp/.env.claude-bridge.on" "$tmp/.env.claude-bridge"
bridged_staging() { LIVE_BIND_IP=127.0.0.1 docker compose -p pickle-staging -f docker-compose.prod.yml -f docker-compose.live.yml -f docker-compose.voice.yml -f docker-compose.staging.yml --project-directory "$tmp" "$@" config --format json; }
node -e '
const fail = (m) => { console.error("✗ " + m); process.exit(1); };
const [off, on] = process.argv.slice(1).map((v) => JSON.parse(v).services);
if (off["claude-bridge"]) fail("스테이징 다리는 profile 을 켠 때만 뜬다");
for (const n of ["api", "worker", "voice"]) {
  if (off[n].environment.MODEL_BRIDGE_URL || off[n].environment.MODEL_BRIDGE_TOKEN) fail(`내부 토큰이 없는 스테이징 ${n} 가 다리를 가리킨다`);
  const e = on[n].environment;
  if (e.MODEL_BRIDGE_URL !== "http://claude-bridge:8093" || e.MODEL_BRIDGE_TOKEN !== "fake-staging-bridge-token") fail(`스테이징 ${n} 의 다리 설정이 다르다`);
  if (e.CLAUDE_CODE_OAUTH_TOKEN) fail(`스테이징 ${n} 가 구독 토큰을 받는다`);
}
const bridge = on["claude-bridge"].environment;
if (bridge.MODEL_BRIDGE_TOKEN !== "fake-staging-bridge-token" || bridge.CLAUDE_CODE_OAUTH_TOKEN !== "marker-oauth") fail("스테이징 다리가 두 토큰을 받지 않는다");
if (["api", "voice"].some((n) => on[n].environment.DEV_CLOCK_ALLOW !== on.worker.environment.DEV_CLOCK_ALLOW)) fail("스테이징의 시험용 경로 조건이 서비스마다 다르다");
' "$(bridged_staging)" "$(STAGING_BRIDGE_TOKEN=fake-staging-bridge-token bridged_staging --profile claude-bridge)"
cp "$tmp/.env.claude-bridge.off" "$tmp/.env.claude-bridge" 2>/dev/null || rm -f "$tmp/.env.claude-bridge"

# fetcher(11 §9): 비밀값·볼륨 없이 두 고정 대역에만 있고, 두 대역은 송신 차단이 덮는다. 스테이징 겹침은 다른 대역을 쓴다.
pool="$(sed -n 's/^fetch_pool="${FETCHER_SUBNET_POOL:-\([0-9./]*\)}"$/\1/p' deploy/live-firewall.sh)"
node -e '
const [prod, staging] = process.argv.slice(1, 3).map((v) => JSON.parse(v));
const pool = process.argv[3];
const fail = (m) => { console.error("✗ " + m); process.exit(1); };
const num = (ip) => ip.split(".").reduce((n, p) => n * 256 + Number(p), 0);
const range = (cidr) => { const [ip, bits] = cidr.split("/"); return [num(ip), num(ip) + 2 ** (32 - Number(bits)) - 1]; };
const [lo, hi] = range(pool);
const s = prod.services;
const f = s.fetcher;
if (f.env_file || f.volumes || f.environment || f.ports || f.network_mode) fail("fetcher 는 env·볼륨·포트 없이 뜬다");
if (Object.keys(f.networks).sort().join() !== "fetch-link,fetch-out") fail("fetcher 는 제 두 망에만 있어야 한다");
if (!f.read_only || f.cap_drop?.join() !== "ALL") fail("fetcher 는 읽기 전용에 capability 없이 돈다");
const members = (net) => Object.entries(s).filter(([, v]) => net in (v.networks ?? {})).map(([n]) => n).sort().join();
if (members("fetch-link") !== "fetcher,worker") fail("fetch-link 에는 worker 와 fetcher 만: " + members("fetch-link"));
if (members("fetch-out") !== "fetcher") fail("fetch-out 에는 fetcher 만: " + members("fetch-out"));
if (prod.networks["fetch-link"].internal !== true) fail("fetch-link 는 internal 이어야 한다");
if (s.worker.environment.PAGE_FETCHER_URL !== "http://fetcher:8095") fail("worker 의 PAGE_FETCHER_URL 이 다르다");
// 풀이기(15 §3.6): 비밀값·볼륨·포트 없이 안쪽 망에만 있고, 읽기 전용에 한도를 건다.
const x = s.extractor;
if (x.env_file || x.volumes || x.environment || x.ports || x.network_mode) fail("extractor 는 env·볼륨·포트 없이 뜬다");
if (Object.keys(x.networks).join() !== "extract" || members("extract") !== "extractor,worker" || prod.networks["extract"]["internal"] !== true) fail("extractor 는 worker 와 둘만 있는 안쪽 망에 있어야 한다: " + members("extract"));
if (!x.read_only || x.cap_drop?.join() !== "ALL" || !x.mem_limit || !x.cpus) fail("extractor 는 읽기 전용에 capability 없이, 메모리·CPU 한도를 두고 돈다");
if (s.worker.environment.EXTRACTOR_URL !== "http://extractor:8096") fail("worker 의 EXTRACTOR_URL 이 다르다");
const subnets = [];
for (const c of [prod, staging]) for (const n of ["fetch-link", "fetch-out"]) {
  const net = c.networks[n];
  if (net.enable_ipv6 !== false) fail(n + " 는 IPv6 를 끈다");
  const cfg = net.ipam?.config ?? [];
  if (cfg.length !== 1) fail(n + " 의 서브넷은 하나다");
  const [a, b] = range(cfg[0].subnet);
  if (a < lo || b > hi) fail(n + " 의 서브넷이 송신 차단 대역 밖이다: " + cfg[0].subnet);
  subnets.push(cfg[0].subnet);
}
if (!staging.services.worker.depends_on.fetcher) fail("스테이징 worker 가 fetcher 에 걸려 있지 않다");
if (new Set(subnets).size !== 4) fail("운영과 스테이징의 fetcher 서브넷이 겹친다: " + subnets);
if (s["egress-guard"] && s["egress-guard"].environment.FETCHER_SUBNET_POOL !== pool) fail("egress-guard 의 대역 기본값이 방화벽 스크립트와 다르다");
' "$cfg" "$staging_cfg" "$pool"

# 시험 CA 를 믿는 금고 노드는 스테이징에서만 쓴다. 태그는 deploy/vault-node 의 입력 해시다.
test_node="ghcr.io/farrar142/pickle-clone:$(bash deploy/vault-node/tag.sh --test-ca)"
grep -qxF "    image: $test_node" docker-compose.staging.yml || { echo "✗ 스테이징의 vault-node 이미지가 $test_node 가 아니다" >&2; exit 1; }
if grep -nE 'vault-node-testca|TEST_CA|test-ca' docker-compose.prod.yml docker-compose.live.yml docker-compose.voice.yml compose.yaml >&2; then echo "✗ 운영·기본 compose 는 시험 CA 가 든 금고 노드를 쓰지 않는다" >&2; exit 1; fi
# voice 파일 없이 겹쳐도 해석된다(갱신 스크립트가 아직 voice 파일을 모를 때).
LIVE_BIND_IP=127.0.0.1 docker compose -p pickle-staging -f docker-compose.prod.yml -f docker-compose.live.yml -f docker-compose.staging.yml --project-directory "$tmp" config --quiet
# 스테이징은 이미지에 든 예시 서비스 목록을 읽는다.
LIVE_BIND_IP=127.0.0.1 docker compose -p pickle-staging -f docker-compose.prod.yml -f docker-compose.live.yml -f docker-compose.staging.yml --project-directory "$tmp" config --format json |
  node -e 'process.exit(JSON.parse(require("node:fs").readFileSync(0,"utf8")).services.api.environment.CONNECT_CATALOG_FILE === "/app/server/apps/api/dev-catalog/services.json" ? 0 : 1)' ||
  { echo "✗ 스테이징이 예시 서비스 목록을 읽지 않는다" >&2; exit 1; }
# 스테이징에 새 필수 값을 두지 않는다.
[ "$(grep -oE '\$\{[A-Z_]+:\?' docker-compose.staging.yml | grep -cvE 'APP_IMAGE|LIVE_')" = 0 ] || { echo "✗ 스테이징 compose 에 새 필수 값이 있다" >&2; exit 1; }
# 6) 새로 띄우는 서버의 profile(https·egress·stub)은 켜지 않으면 없다. 켜면 밖에 더 여는 것은 프록시의 둘뿐이고, 가짜 모델은 stub 에만 있다.
started() { docker compose -p pickle-clone -f docker-compose.prod.yml -f docker-compose.live.yml -f docker-compose.voice.yml --project-directory "$tmp" "$@" config --format json; }
node -e '
const fail = (m) => { console.error("✗ " + m); process.exit(1); };
const [plain, all] = process.argv.slice(1).map((v) => JSON.parse(v).services);
for (const n of ["proxy", "egress-guard", "stub-llm"]) if (plain[n]) fail(n + " 는 profile 을 켠 때만 뜬다");
for (const n of ["api", "worker"]) if (plain[n].environment.DEV_AUTHORIZE_OPEN !== "") fail(`운영 ${n} 의 DEV_AUTHORIZE_OPEN 은 비어 있어야 한다`);
for (const n of ["api", "worker", "voice"]) if (plain[n].environment.PHONE_FAKE_ALLOW !== "" || plain[n].environment.DEV_CLOCK_ALLOW) fail(`운영 ${n} 에 가짜 상대·시험 시계가 열려 있다`);
if (Object.values(plain).some((s) => s.environment?.DEV_LLM_ALLOW === "1")) fail("가짜 모델 문이 기본으로 열려 있다");
const open = (s) => Object.entries(s).flatMap(([n, v]) => (v.ports ?? []).filter((p) => p.host_ip !== "127.0.0.1").map((p) => `${n}:${p.target}`)).sort();
const added = open(all).filter((p) => !open(plain).includes(p));
if (added.join() !== "proxy:443,proxy:80") fail("profile 이 밖에 더 여는 포트가 다르다: " + added);
const host = Object.entries(all).filter(([, v]) => v.network_mode === "host").map(([n]) => n).sort();
if (host.join() !== "coturn,egress-guard") fail("호스트 망은 coturn 과 egress-guard 뿐이어야 한다: " + host);
if (Object.keys(all.proxy.networks).sort().join() !== "default,live-edge") fail("프록시는 default 와 live-edge 에만 붙는다");
' "$(started)" "$(started --profile https --profile egress --profile stub)"
# 서비스 목록의 마운트는 api 에만, 읽기 전용이고 값이 없으면 /dev/null 이다.
node -e '
const fail = (m) => { console.error("✗ " + m); process.exit(1); };
const services = JSON.parse(process.argv[1]).services;
const targets = ["/etc/pickle/connect-catalog.json", "/etc/pickle/connect-catalog-icons"];
const mounted = Object.entries(services).flatMap(([n, s]) => (s.volumes ?? []).filter((v) => targets.includes(v.target)).map((v) => [n, v.target, v.source, v.read_only === true].join(" ")));
const want = targets.map((t) => ["api", t, "/dev/null", true].join(" "));
if (mounted.sort().join() !== want.sort().join()) fail("서비스 목록의 마운트가 다르다: " + mounted);
const env = services.api.environment;
if (env.CONNECT_CATALOG_FILE !== targets[0] || env.CONNECT_CATALOG_ICONS_DIR !== targets[1]) fail("api 가 마운트한 서비스 목록을 읽지 않는다");
' "$(CONNECT_CATALOG_FILE= CONNECT_CATALOG_ICONS_DIR= started)"
# 7) 가짜 가게 겹침(docker-compose.stub.yml)은 start.sh 만 쓴다. 가게는 받은 주소에서만 듣고, 송신 차단의 예외는 그 주소의 TCP 8091 하나다.
stubbed="$(STUB_CONNECT_CATALOG_FILE=/app/server/apps/api/dev-catalog/services.json STUB_MCP_SERVERS_FILE=/app/server/apps/api/dev-mcp/servers.json STUB_MCP_ALLOW_HOSTS=dev-mcp STUB_SHOP_IP=192.0.2.1 STUB_SHOP_DASH=192-0-2-1 started -f docker-compose.stub.yml --profile https --profile egress --profile stub --profile stub-mcp --profile turn-local)"
node -e '
const fail = (m) => { console.error("✗ " + m); process.exit(1); };
const s = JSON.parse(process.argv[1]).services;
for (const n of ["api", "worker"]) if (s[n].environment.MCP_SERVERS_FILE !== "/app/server/apps/api/dev-mcp/servers.json") fail(n + " 가 가짜 MCP 서버 목록을 읽지 않는다");
if (s.api.environment.CONNECT_CATALOG_FILE !== "/app/server/apps/api/dev-catalog/services.json") fail("api 가 예시 서비스 목록을 읽지 않는다");
const shop = s.devshop;
if (shop?.network_mode !== "host" || shop.environment.DEV_SHOP_HOST !== "192.0.2.1" || (shop.ports ?? []).length) fail("가짜 가게는 받은 주소에서만 듣고 포트를 게시하지 않는다");
if (s["egress-guard"].environment.FETCHER_SUBNET_POOL !== "10.241.0.0/22") fail("송신 차단이 fetcher 대역을 받지 않는다");
if (s["egress-guard"].environment.LIVE_FW_HOST_ALLOW !== "192.0.2.1:8091") fail("송신 차단의 예외는 가게의 주소와 포트 하나다");
if (s["egress-guard"].environment.LIVE_FW_ALLOW) fail("스텁이 게시 포트의 예외를 연다");
if (s["dev-tls"]?.ports?.length) fail("가짜 https 문은 포트를 게시하지 않는다");
const turn = s["turn-local"]?.ports ?? [];
if (turn.length !== 1 || turn[0].host_ip !== "127.0.0.1" || turn[0].target !== 3478) fail("직접 조작의 중계는 127.0.0.1:3478 로만 잇는다");
' "$stubbed"
[ -z "$(STUB_SHOP_IP= STUB_SHOP_DASH= started -f docker-compose.stub.yml --profile egress | node -e 'process.stdout.write(JSON.parse(require("node:fs").readFileSync(0,"utf8")).services["egress-guard"].environment.LIVE_FW_HOST_ALLOW||"")')" ] || { echo "✗ 가게가 없는데 송신 차단이 열린다" >&2; exit 1; }
! grep -q 'docker-compose.stub.yml' deploy/deploy.sh || { echo "✗ 운영 배포가 가짜 가게를 겹친다" >&2; exit 1; }
! grep -qE 'DEV_COMPUTER_|dev-tls' docker-compose.prod.yml docker-compose.live.yml docker-compose.voice.yml compose.yaml server/Dockerfile deploy/deploy.sh || { echo "✗ 운영 구성에 시험 CA 가 들어 있다" >&2; exit 1; }
! grep -qE 'LIVE_FW(_HOST)?_ALLOW' docker-compose.prod.yml docker-compose.live.yml docker-compose.voice.yml || { echo "✗ 운영 compose 가 송신 차단을 연다" >&2; exit 1; }
! grep -q 'MODEL_BRIDGE_URL.*CLAUDE_CODE_OAUTH_TOKEN' docker-compose*.yml || { echo "✗ 구독 토큰이 있다는 것만으로 다리 주소가 채워진다" >&2; exit 1; }
# 막은 길(api 의 /internal, LiveKit 의 /twirp)이 프록시 설정에 있다.
grep -q 'handle /internal/\*' deploy/proxy/Caddyfile && grep -q 'handle /twirp/\*' deploy/proxy/Caddyfile || { echo "✗ 프록시가 안쪽 길을 막지 않는다" >&2; exit 1; }
echo "✓ compose 검사 통과"
