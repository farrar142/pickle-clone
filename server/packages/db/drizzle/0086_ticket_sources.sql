CREATE TABLE "review_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"url" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "review_submissions_status_check" CHECK ("review_submissions"."status" IN ('pending', 'granted', 'rejected'))
);
--> statement-breakpoint
CREATE TABLE "ticket_purchases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"price" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_purchases_kind_check" CHECK ("ticket_purchases"."kind" IN ('full', 'half')),
	CONSTRAINT "ticket_purchases_status_check" CHECK ("ticket_purchases"."status" IN ('pending', 'paid', 'refunded'))
);
--> statement-breakpoint
CREATE TABLE "usage_periods" (
	"user_id" uuid NOT NULL,
	"period" text NOT NULL,
	"used" bigint DEFAULT 0 NOT NULL,
	"reset_at" timestamp with time zone NOT NULL,
	CONSTRAINT "usage_periods_user_id_period_pk" PRIMARY KEY("user_id","period"),
	CONSTRAINT "usage_periods_period_check" CHECK ("usage_periods"."period" IN ('week', 'month', 'year'))
);
--> statement-breakpoint
ALTER TABLE "usage_tickets" DROP CONSTRAINT "usage_tickets_reason_check";--> statement-breakpoint
DROP INDEX "usage_tickets_grant_idx";--> statement-breakpoint
ALTER TABLE "usage_tickets" ADD COLUMN "source" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "review_submissions" ADD CONSTRAINT "review_submissions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_purchases" ADD CONSTRAINT "ticket_purchases_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_periods" ADD CONSTRAINT "usage_periods_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "review_submissions_open_idx" ON "review_submissions" USING btree ("user_id") WHERE "review_submissions"."status" <> 'rejected';--> statement-breakpoint
CREATE INDEX "ticket_purchases_user_idx" ON "ticket_purchases" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "usage_tickets_grant_idx" ON "usage_tickets" USING btree ("user_id","reason","source","seq");--> statement-breakpoint
ALTER TABLE "usage_tickets" ADD CONSTRAINT "usage_tickets_reason_check" CHECK ("usage_tickets"."reason" IN ('onboarding', 'friends', 'invite', 'review', 'event', 'purchase'));