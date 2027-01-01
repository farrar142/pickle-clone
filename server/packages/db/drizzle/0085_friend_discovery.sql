ALTER TABLE "friend_requests" DROP CONSTRAINT "friend_requests_state_check";--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "suggest_me" boolean;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "birthday_visible" boolean;--> statement-breakpoint
ALTER TABLE "friend_requests" ADD CONSTRAINT "friend_requests_state_check" CHECK ("friend_requests"."state" IN ('pending', 'accepted', 'declined', 'withdrawn'));