ALTER TABLE "calls" ADD COLUMN "session_id" uuid;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "paused_reason" text;