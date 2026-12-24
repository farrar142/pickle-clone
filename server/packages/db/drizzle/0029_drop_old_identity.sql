-- 0025·0028 이 `oidc` 로 베낀 원본 행을 지운다. 같은 사용자·같은 subject 의 `oidc` 행이 있는 것만 지운다.
-- `issuer` 가 적힌 행은 설정한 발급자가 쓰고 있는 것이라 남긴다.
DELETE FROM "auth_identities" AS "old"
WHERE "old"."provider" NOT IN ('self', 'password', 'oidc')
  AND "old"."issuer" IS NULL
  AND EXISTS (
    SELECT 1 FROM "auth_identities" AS "new"
    WHERE "new"."provider" = 'oidc' AND "new"."user_id" = "old"."user_id" AND "new"."subject" = "old"."subject"
  );
