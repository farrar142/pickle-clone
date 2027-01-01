ALTER TABLE "ticket_purchases" DROP CONSTRAINT "ticket_purchases_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "ticket_purchases" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "ticket_purchases" ADD CONSTRAINT "ticket_purchases_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;