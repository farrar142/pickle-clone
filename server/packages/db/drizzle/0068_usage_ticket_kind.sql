ALTER TABLE "usage_tickets" ADD COLUMN "kind" text DEFAULT 'full' NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_tickets" ADD CONSTRAINT "usage_tickets_kind_check" CHECK ("usage_tickets"."kind" IN ('full', 'half'));--> statement-breakpoint
-- 이미 쓰는 사용자: 온보딩을 마친 계정에 1장, 서로 추가한 친구가 3명 이상이면 3장 더(명세 21 §3).
INSERT INTO "usage_tickets" ("user_id", "reason", "seq")
SELECT "id", 'onboarding', 0 FROM "users" WHERE "onboarding_step" = 'done'
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "usage_tickets" ("user_id", "reason", "seq")
SELECT f."user_id", 'friends', s."seq"
FROM (
  SELECT c."user_id" FROM "contacts" c
  JOIN "contacts" back ON back."user_id" = c."peer_user_id" AND back."peer_user_id" = c."user_id"
  GROUP BY c."user_id" HAVING count(*) >= 3
) f CROSS JOIN generate_series(0, 2) AS s("seq")
ON CONFLICT DO NOTHING;
