-- 외부 OIDC 신원의 공급자 값을 `oidc` 로. 배포가 바뀌는 동안 앞 판 API 도 로그인해야 하므로 옛 행은 지우지 않고 베낀다.
INSERT INTO "auth_identities" ("user_id", "provider", "subject", "email")
SELECT "user_id", 'oidc', "subject", "email" FROM "auth_identities" WHERE "provider" NOT IN ('self', 'oidc')
ON CONFLICT ("provider", "subject") DO NOTHING;
