ALTER TABLE "permission_requests" ADD COLUMN "judging_message_id" uuid;--> statement-breakpoint
ALTER TABLE "permission_requests" ADD COLUMN "held_option_id" text;--> statement-breakpoint
ALTER TABLE "permission_requests" ADD COLUMN "held_at" timestamp with time zone;