ALTER TABLE "permission_requests" DROP CONSTRAINT "permission_requests_kind_check";--> statement-breakpoint
ALTER TABLE "permission_requests" ADD COLUMN "takeover" jsonb;--> statement-breakpoint
ALTER TABLE "permission_requests" ADD CONSTRAINT "permission_requests_takeover_pair" CHECK (("permission_requests"."kind" = 'takeover') = ("permission_requests"."takeover" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "permission_requests" ADD CONSTRAINT "permission_requests_kind_check" CHECK ("permission_requests"."kind" IN ('permission', 'vault', 'takeover'));