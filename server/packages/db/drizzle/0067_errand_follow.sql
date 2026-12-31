ALTER TABLE "peer_errands" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "peer_errands" ADD COLUMN "follows_errand_id" uuid;--> statement-breakpoint
ALTER TABLE "peer_errands" ADD CONSTRAINT "peer_errands_follows_errand_id_peer_errands_id_fk" FOREIGN KEY ("follows_errand_id") REFERENCES "public"."peer_errands"("id") ON DELETE set null ON UPDATE no action;