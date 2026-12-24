ALTER TABLE "pc_commands" ADD COLUMN "program" text;--> statement-breakpoint
ALTER TABLE "pcs" ADD COLUMN "screen" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pcs" ADD COLUMN "pending_revokes" jsonb DEFAULT '{}'::jsonb NOT NULL;