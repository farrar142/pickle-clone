ALTER TABLE "friend_requests" DROP CONSTRAINT "friend_requests_state_check";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "suggest_me" boolean;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "birthday_visible" boolean;--> statement-breakpoint
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_state_check" CHECK ("friend_requests"."state" IN ('pending', 'accepted', 'declined', 'withdrawn'));--> statement-breakpoint
UPDATE "users" SET "birthday_visible" = ("birth_date" <= current_date - make_interval(years => CASE WHEN "country" = 'KR' THEN 19 ELSE 18 END)) WHERE "birth_date" IS NOT NULL;
