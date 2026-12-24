#!/usr/bin/env bash
# 셀프 서버(compose.self.yaml)가 운영을 따라가는지: 운영의 서비스·환경 이름이 deploy/self/prod-names 에 모두 있고,
# 함께 쓰는 서비스의 격리 설정이 운영보다 약하지 않고, 개발용 문이 기본값에서 닫혀 있는지 본다(compose_check.sh 가 부른다).
#   bash scripts/ci/self_coverage.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
files=(docker-compose.prod.yml docker-compose.live.yml docker-compose.voice.yml)
# 운영 구성은 값을 넣지 않고 모양만 읽는다.
prod_args=()
for f in "${files[@]}"; do prod_args+=(-f "$f"); done
docker compose -p pickle-clone "${prod_args[@]}" --profile '*' config --no-interpolate --no-env-resolution --format json >"$tmp/prod.json"
docker compose -f compose.self.yaml --env-file /dev/null --profile '*' config --format json >"$tmp/self.json"
{
  sed -n 's/^\([A-Z][A-Z0-9_]*\)=.*/\1/p' .env.example
  # `$$이름` 은 컨테이너 안의 변수다.
  sed 's/\$\$//g' "${files[@]}" | grep -oE '\$\{[A-Z][A-Z0-9_]*' | cut -c3-
} | sort -u >"$tmp/env"

node -e '
const fs = require("fs");
const [prod, self] = [1, 2].map((i) => JSON.parse(fs.readFileSync(process.argv[i], "utf8")));
const envs = fs.readFileSync(process.argv[3], "utf8").split("\n").filter(Boolean);
const bad = [];
const listed = { service: new Map(), env: new Map() };
for (const line of fs.readFileSync("deploy/self/prod-names", "utf8").split("\n")) {
  if (!line.trim() || /^#/.test(line)) continue;
  const [kind, how, ...names] = line.trim().split(/\s+/);
  if (!listed[kind] || !/^(on|setup|fixed|env|dev|#\d+)$/.test(how)) { bad.push("읽을 수 없는 줄: " + line); continue; }
  for (const n of names) {
    if (listed[kind].has(n)) bad.push(`${n} 이 두 번 적혀 있다`);
    listed[kind].set(n, how);
  }
}
for (const [kind, names] of [["service", Object.keys(prod.services)], ["env", envs]]) {
  for (const n of names) if (!listed[kind].has(n)) bad.push(`운영의 ${kind} ${n} 의 셀프 서버 처리가 없다 — deploy/self/prod-names 에 적는다`);
  for (const n of listed[kind].keys()) if (!names.includes(n)) bad.push(`운영에 없는 ${kind} 이 적혀 있다: ${n}`);
}
const pending = (s) => (s.profiles ?? []).some((p) => p.startsWith("pending-"));
for (const [n, how] of listed.service) {
  if (how === "on" && (!self.services[n] || pending(self.services[n]))) bad.push(`${n} 은 on 인데 셀프 서버에 없다`);
}

// 격리: 읽기 전용·권한 버리기·안쪽 망은 운영이 가진 것을 셀프 서버도 가진다.
for (const [n, p] of Object.entries(prod.services)) {
  const s = self.services[n];
  if (!s) continue;
  if (p.read_only && !s.read_only) bad.push(`${n}: read_only 가 빠졌다`);
  for (const k of ["cap_drop", "security_opt"]) for (const v of p[k] ?? []) if (!(s[k] ?? []).includes(v)) bad.push(`${n}: ${k} ${v} 가 빠졌다`);
  if (p.pids_limit && !s.pids_limit) bad.push(`${n}: pids_limit 가 빠졌다`);
}
for (const [net, v] of Object.entries(prod.networks ?? {})) {
  if (v?.internal && self.networks[net] && !self.networks[net].internal) bad.push(`${net} 망은 internal 이어야 한다`);
}

// 개발용 문은 아무것도 적지 않은 상태에서 닫혀 있다(연습용 모델 dev-llm 은 stub 프로필에서만 뜬다).
for (const [n, s] of Object.entries(self.services)) {
  if (n === "dev-llm") continue;
  for (const [k, v] of Object.entries(s.environment ?? {})) if (/(^DEV_|_STUB_|_ALLOW$)/.test(k) && v) bad.push(`${n}: ${k} 가 켜져 있다`);
}
if (bad.length) { console.error(bad.map((b) => "✗ " + b).join("\n")); process.exit(1); }
' "$tmp/prod.json" "$tmp/self.json" "$tmp/env"
echo "✓ 셀프 서버가 운영 이름을 모두 다룬다"
