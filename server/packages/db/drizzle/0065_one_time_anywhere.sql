ALTER TABLE "vault_one_time" ALTER COLUMN "task_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "vault_one_time" ALTER COLUMN "site" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "vault_one_time" ADD COLUMN "confirmed" jsonb DEFAULT '[]'::jsonb NOT NULL;