ALTER TABLE "vault_keys" ADD COLUMN "taken_by_model" text;--> statement-breakpoint
ALTER TABLE "vault_keys" ADD COLUMN "taken_at" timestamp with time zone;