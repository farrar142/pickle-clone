CREATE TABLE "usage_charges" (
	"user_id" uuid NOT NULL,
	"key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_charges_user_id_key_pk" PRIMARY KEY("user_id","key")
);
--> statement-breakpoint
ALTER TABLE "ticket_purchases" ADD COLUMN "key" text;--> statement-breakpoint
ALTER TABLE "ticket_purchases" ADD COLUMN "store" text;--> statement-breakpoint
ALTER TABLE "ticket_purchases" ADD COLUMN "store_ref" text;--> statement-breakpoint
ALTER TABLE "usage_charges" ADD CONSTRAINT "usage_charges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_purchases_key_unique" ON "ticket_purchases" USING btree ("user_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_purchases_ref_unique" ON "ticket_purchases" USING btree ("store","store_ref");