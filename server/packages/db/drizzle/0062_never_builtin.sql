ALTER TABLE "never_items" ADD COLUMN "builtin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "never_items_builtin_idx" ON "never_items" USING btree ("user_id") WHERE "never_items"."builtin";--> statement-breakpoint
-- 이미 쓰는 사용자에게 기본 줄을 넣는다(명세 21 §5). 두 번 돌아도 한 사람에 한 줄이다.
INSERT INTO "never_items" ("user_id", "text", "builtin")
SELECT "id", '카드 번호, 비밀번호, 인증번호처럼 알려지면 안 되는 값', true FROM "users" WHERE "deleted_at" IS NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- 만들어 두고 아직 안 보낸 말은 새 목록으로 다시 만든다.
UPDATE "users" SET "share_version" = "share_version" + 1 WHERE "deleted_at" IS NULL;
