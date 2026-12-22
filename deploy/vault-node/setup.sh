#!/bin/sh
# 접근 기록의 Object Lock 버킷 둘과 MinIO 계정 둘(노드 쓰기용, api 읽기용)을 만든다. 여러 번 돌려도 결과가 같다.
# MinIO 이미지(sh·mc 가 있다) 안에서 돈다:  docker compose run --rm -T vault-setup < deploy/vault-node/setup.sh
# 비밀값은 mc 의 표준 입력으로만 넘기고 아무것도 찍지 않는다.
set -eu

main() {
  : "${MINIO_ROOT_USER:?}" "${MINIO_ROOT_PASSWORD:?}" "${VAULT_LOG_NAME:?}"
  : "${CREDENTIAL_ENCLAVE_LOG_ACCESS_KEY_ID:?}" "${CREDENTIAL_ENCLAVE_LOG_SECRET_ACCESS_KEY:?}"
  : "${VAULT_LOG_READ_ACCESS_KEY:?}" "${VAULT_LOG_READ_SECRET_KEY:?}"
  endpoint=${VAULT_SETUP_ENDPOINT:-http://minio:9000}
  export MC_CONFIG_DIR=/tmp/mc

  # 버킷 이름은 vault-node 가 정하는 꼴이다(buckets=1).
  numbered=$VAULT_LOG_NAME-0000
  hashed=$(printf 'pickle.secure.v4.log-bucket-name\n%s' "$numbered" | sha256sum | cut -c1-8)-$numbered

  # minio 는 healthcheck 가 없어 방금 다시 만들어졌을 수 있다. 붙을 때까지 기다린다.
  tries=0
  until printf '%s\n%s\n' "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" | mc alias set store "$endpoint" >/dev/null 2>&1 \
    && mc ls store >/dev/null 2>&1; do
    tries=$((tries + 1))
    [ "$tries" -lt 60 ] || { echo "MinIO 에 붙지 못했다" >&2; exit 1; }
    sleep 1
  done

  for bucket in "$numbered" "$hashed"; do
    mc mb --with-lock --ignore-existing "store/$bucket" >/dev/null
    # --ignore-existing 은 Object Lock 없이 만들어진 버킷도 넘긴다. 켜져 있는지 따로 본다.
    mc retention info --default "store/$bucket" >/dev/null 2>&1 || { echo "Object Lock 이 없는 버킷이다: $bucket" >&2; exit 1; }
  done

  cat >/tmp/node.json <<JSON
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["s3:PutObject","s3:PutObjectRetention"],"Resource":["arn:aws:s3:::$numbered/*","arn:aws:s3:::$hashed/*"]},
 {"Effect":"Allow","Action":["s3:ListBucketVersions"],"Resource":["arn:aws:s3:::$numbered","arn:aws:s3:::$hashed"]}
]}
JSON
  cat >/tmp/reader.json <<JSON
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["s3:GetObject"],"Resource":["arn:aws:s3:::$hashed/*"]}
]}
JSON

  account vault-node /tmp/node.json "$CREDENTIAL_ENCLAVE_LOG_ACCESS_KEY_ID" "$CREDENTIAL_ENCLAVE_LOG_SECRET_ACCESS_KEY"
  account vault-reader /tmp/reader.json "$VAULT_LOG_READ_ACCESS_KEY" "$VAULT_LOG_READ_SECRET_KEY"
  echo "vault-setup: 버킷 2, 계정 2 준비됨"
}

# account <정책 이름> <정책 파일> <access key> <secret key> — 있으면 비밀값과 정책을 지금 값으로 덮는다.
account() {
  printf '%s\n%s\n' "$3" "$4" | mc admin user add store >/dev/null 2>&1 || { echo "계정을 만들지 못했다: $1" >&2; exit 1; }
  mc admin policy create store "$1" "$2" >/dev/null
  mc admin policy attach store "$1" --user "$3" >/dev/null 2>&1 \
    || mc admin policy entities store --user "$3" --json | grep -q "\"$1\"" \
    || { echo "정책을 붙이지 못했다: $1" >&2; exit 1; }
}

# 스크립트를 표준 입력으로 받아도 안의 명령이 나머지를 먹지 않게 한다.
main </dev/null
