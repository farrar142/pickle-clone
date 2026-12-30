ALTER TABLE "phone_calls" ADD COLUMN "night_ok" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN "shared_number_hash" text;