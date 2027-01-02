CREATE TABLE "admin_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"admin_id" uuid,
	"action" text NOT NULL,
	"target" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin_sessions" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "usage_tickets" DROP CONSTRAINT "usage_tickets_reason_check";--> statement-breakpoint
ALTER TABLE "auth_flows" ALTER COLUMN "app_challenge" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "staff_access_logs" ALTER COLUMN "staff" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "auth_flows" ADD COLUMN "admin_browser" text;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "admin_sessions" ADD CONSTRAINT "admin_sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "admin_actions_created_idx" ON "admin_actions" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "admin_sessions_user_idx" ON "admin_sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "admin_sessions_expires_idx" ON "admin_sessions" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "auth_flows" ADD CONSTRAINT "auth_flows_kind_check" CHECK (("auth_flows"."app_challenge" IS NULL) <> ("auth_flows"."admin_browser" IS NULL));--> statement-breakpoint
ALTER TABLE "usage_tickets" ADD CONSTRAINT "usage_tickets_reason_check" CHECK ("usage_tickets"."reason" IN ('onboarding', 'friends', 'invite', 'review', 'event', 'purchase', 'admin'));