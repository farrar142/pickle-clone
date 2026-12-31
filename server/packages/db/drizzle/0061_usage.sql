CREATE TABLE "usage_tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"seq" integer DEFAULT 0 NOT NULL,
	"used_at" timestamp with time zone,
	"use_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_tickets_reason_check" CHECK ("usage_tickets"."reason" IN ('onboarding', 'friends'))
);
--> statement-breakpoint
CREATE TABLE "usage_windows" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"used" bigint DEFAULT 0 NOT NULL,
	"reset_at" timestamp with time zone NOT NULL,
	"phone_reset_at" timestamp with time zone,
	"skip_noticed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "ticket_auto" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "usage_tickets" ADD CONSTRAINT "usage_tickets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_windows" ADD CONSTRAINT "usage_windows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "usage_tickets_grant_idx" ON "usage_tickets" USING btree ("user_id","reason","seq");