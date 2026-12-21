ALTER TABLE "messages" ADD COLUMN "seq" bigint;--> statement-breakpoint
CREATE INDEX "messages_user_seq_idx" ON "messages" USING btree ("user_id","seq");