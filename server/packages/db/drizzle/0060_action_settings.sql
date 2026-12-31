ALTER TABLE "connections" ADD COLUMN "actions" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "phone_actions" jsonb DEFAULT '{}'::jsonb NOT NULL;