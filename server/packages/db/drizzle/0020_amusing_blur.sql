ALTER TABLE "artifacts" ADD COLUMN "tainted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "pc_read" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD COLUMN "tainted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD COLUMN "pc_read" boolean DEFAULT false NOT NULL;