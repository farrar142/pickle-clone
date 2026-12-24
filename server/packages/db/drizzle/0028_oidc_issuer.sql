ALTER TABLE "auth_flows" ADD COLUMN "provider" text;--> statement-breakpoint
ALTER TABLE "auth_identities" ADD COLUMN "issuer" text;--> statement-breakpoint
-- 0025 를 돌린 뒤 앞 판 API 가 옛 공급자 값으로만 만든 신원. 이제 `SUBJECT_KEY` 로만 찾으므로 한 번 더 베낀다.
INSERT INTO "auth_identities" ("user_id", "provider", "subject", "email")
SELECT "user_id", 'oidc', "subject", "email" FROM "auth_identities" WHERE "provider" NOT IN ('self', 'password', 'oidc')
ON CONFLICT ("provider", "subject") DO NOTHING;
