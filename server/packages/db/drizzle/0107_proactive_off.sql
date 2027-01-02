ALTER TABLE "users" ADD COLUMN "proactive_off" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "proactive_mutes" jsonb DEFAULT '[]'::jsonb NOT NULL;