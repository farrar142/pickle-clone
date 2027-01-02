CREATE TABLE "suggestion_seen" (
	"user_id" uuid NOT NULL,
	"target_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "suggestion_seen_key" UNIQUE("user_id","target_hash")
);
--> statement-breakpoint
ALTER TABLE "automation_usage" DROP CONSTRAINT "automation_usage_kind_check";--> statement-breakpoint
ALTER TABLE "held_notices" DROP CONSTRAINT "held_notices_kind_check";--> statement-breakpoint
ALTER TABLE "pending_actions" DROP CONSTRAINT "pending_actions_kind_check";--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "next_watch_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "proactive_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "suggestion_seen" ADD CONSTRAINT "suggestion_seen_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_usage" ADD CONSTRAINT "automation_usage_kind_check" CHECK ("automation_usage"."kind" IN ('judge', 'mail', 'extract', 'card', 'notice', 'computer', 'suggest_mail', 'suggest_judge'));--> statement-breakpoint
ALTER TABLE "held_notices" ADD CONSTRAINT "held_notices_kind_check" CHECK ("held_notices"."kind" IN ('event', 'run', 'request', 'suggestion', 'proactive'));--> statement-breakpoint
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_kind_check" CHECK ("pending_actions"."kind" IN ('connect', 'calendar_add', 'calendar_change', 'calendar_delete', 'mail_change', 'mail_send', 'phone_call', 'automation_offer', 'mcp_add', 'profile_intro', 'suggestion'));