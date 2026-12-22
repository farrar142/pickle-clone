#!/bin/sh
# MinIO 컨테이너 안에서 돈다: Object Lock 버킷 둘과 node(쓰기·버전 목록)·읽기(hashed 버킷 읽기) 계정.
# 사용: test-minio-setup.sh <numbered 버킷> <hashed 버킷>
set -eu
numbered=$1
hashed=$2

mc alias set local http://127.0.0.1:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null
for bucket in "$numbered" "$hashed"; do
  mc mb --with-lock "local/$bucket" >/dev/null
done

cat >/tmp/node.json <<EOF
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["s3:PutObject","s3:PutObjectRetention"],"Resource":["arn:aws:s3:::$numbered/*","arn:aws:s3:::$hashed/*"]},
 {"Effect":"Allow","Action":["s3:ListBucketVersions"],"Resource":["arn:aws:s3:::$numbered","arn:aws:s3:::$hashed"]}
]}
EOF
cat >/tmp/reader.json <<EOF
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":["s3:GetObject"],"Resource":["arn:aws:s3:::$hashed/*"]}
]}
EOF

mc admin user add local fakenodeuser fake-node-secret-for-tests >/dev/null
mc admin user add local fakereaduser fake-read-secret-for-tests >/dev/null
mc admin policy create local vault-node /tmp/node.json >/dev/null
mc admin policy create local vault-reader /tmp/reader.json >/dev/null
mc admin policy attach local vault-node --user fakenodeuser >/dev/null
mc admin policy attach local vault-reader --user fakereaduser >/dev/null
