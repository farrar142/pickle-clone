#!/usr/bin/env bash
# 옛 작업 루프를 지워도 되는지의 확인(명세 12 §11 의 2·3). 배포 기계에서 부른다. 1분 안에 끝나고 읽기만 하며, 수만 찍는다.
#   bash deploy/check-task-engine.sh
# 프로젝트 이름은 PICKLE_PROJECT(기본 pickle-clone).
# 종료 코드: 0 통과, 1 모자람(건수가 아직 안 찼다), 2 나쁨(엔진 때문의 실패), 3 확인 필요(DB 로 못 가르는 실패), 4 확인 못 함.
# 시험: deploy/check_task_engine_test.sh, 질의는 server/packages/db/tests/checkTaskEngine.test.ts
set -uo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"
project="${PICKLE_PROJECT:-pickle-clone}"

unreadable() {
  echo "확인 못 함: $1" >&2
  exit 4
}
# compose exec 는 compose 파일을 찾아야 해서 컨테이너를 label 로 찾는다.
container() {
  timeout 3 docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$1" 2>/dev/null | head -n 1
}

db="$(container db)"
[ -n "$db" ] || unreadable 'db 가 떠 있지 않다'
worker="$(container worker)"
[ -n "$worker" ] || unreadable 'worker 가 떠 있지 않다'

# docker·psql 의 오류 글에는 값이 섞일 수 있어 버린다.
rows="$(timeout 20 docker exec -i "$db" sh -c \
  'PGOPTIONS="-c default_transaction_read_only=on -c statement_timeout=15000" exec psql -X -q -tA -F " " -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' \
  <"$repo/deploy/check-task-engine.sql" 2>/dev/null)" || unreadable 'DB 를 읽지 못했다'
graph_ids="$(timeout 5 docker exec "$worker" sh -c 'printf "%s" "$TASK_GRAPH_USER_IDS"' 2>/dev/null)" || unreadable 'worker 의 설정을 읽지 못했다'

done_n=0 card_n=0 engine_fail=0 no_checkpoint=0 unknown=0
echo '엔진·상태별 작업 수'
fails=()
while read -r key a b n; do
  case "$key" in
    engine) echo "  $a $b $n" ;;
    done) done_n=$n ;;
    card) card_n=$n ;;
    engine_fail) engine_fail=$((engine_fail + n)) ;;
    no_checkpoint) no_checkpoint=$n ;;
    fail)
      case "$a" in
        engine_mismatch | engine_unsupported) ;;
        # 밖의 것이 없거나 늦어 난 실패.
        model_timeout | model_unavailable | storage_failed | pc_offline | computer_unavailable) fails+=("  $a $n (밖의 원인)") ;;
        *)
          fails+=("  $a $n (못 가름)")
          unknown=$((unknown + n))
          ;;
      esac
      ;;
  esac
done <<<"$rows"

# TASK_GRAPH_USER_IDS 는 갈래만 찍는다(루프 엔진이 남아 있는 버전의 설정). off 가 있으면 off 가 먼저다.
ids="$(printf '%s' "$graph_ids" | tr ',' '\n' | tr -d ' \t\r' | sed '/^$/d' | sort -u)"
if [ -z "$ids" ]; then kind='빔'
elif grep -qx 'off' <<<"$ids"; then kind='off'
elif grep -qx '\*' <<<"$ids"; then kind='*'
else kind="목록($(grep -c . <<<"$ids")명)"; fi

# worker 로그는 지금 컨테이너의 것만 남아 있다. 있으면 나쁨의 근거로만 쓴다.
logged="$(set -o pipefail; timeout 10 docker logs "$worker" 2>&1 | awk '/task_engine_mismatch/ { n++ } END { print n + 0 }')" || logged='못 읽음'

echo "graph 로 끝난 작업: $done_n (20 이상)"
echo "그 가운데 카드로 멈췄다 이어 끝난 작업: $card_n (5 이상)"
echo "엔진 실패(error_code engine_mismatch·engine_unsupported): $engine_fail (0)"
echo "지금 worker 로그의 task_engine_mismatch: $logged (0)"
echo "체크포인트 없는 대기 graph 작업: $no_checkpoint (0)"
if [ "${#fails[@]}" -gt 0 ]; then
  echo '실패한 graph 작업(error_code 별)'
  printf '%s\n' "${fails[@]}"
fi
if [ "$unknown" -gt 0 ]; then
  echo "「못 가름」 ${unknown}건은 DB 로는 엔진 때문인지 알 수 없다. worker 로그의 task_failed 줄과 그 앞 오류로 가른다."
fi
echo "worker 의 TASK_GRAPH_USER_IDS: $kind"

if [ "$engine_fail" -gt 0 ] || [ "$no_checkpoint" -gt 0 ] || { [ "$logged" != '못 읽음' ] && [ "$logged" -gt 0 ]; }; then
  echo '✗ 나쁨'
  exit 2
fi
if [ "$unknown" -gt 0 ] || [ "$logged" = '못 읽음' ]; then
  echo '? 확인 필요'
  exit 3
fi
if [ "$done_n" -lt 20 ] || [ "$card_n" -lt 5 ]; then
  echo '… 모자람'
  exit 1
fi
echo '✓ 통과'
