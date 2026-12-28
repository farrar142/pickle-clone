ALTER TABLE "phone_inbound" ADD COLUMN "room" text;--> statement-breakpoint
ALTER TABLE "phone_inbound" ADD COLUMN "refused" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "phone_inbound" ADD COLUMN "noticed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "phone_usage" ADD COLUMN "number_hash" text;