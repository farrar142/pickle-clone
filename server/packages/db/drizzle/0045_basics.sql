CREATE TABLE "account_deletions" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"session_ids" jsonb NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "contact_group_members" (
	"group_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	CONSTRAINT "contact_group_members_group_id_contact_id_pk" PRIMARY KEY("group_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "contact_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_groups_user_name_key" UNIQUE("user_id","name")
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"body" text NOT NULL,
	"message_text" text,
	"app_version" text,
	"os" text,
	"model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reports_kind_check" CHECK ("reports"."kind" IN ('chat', 'voice', 'apps', 'friends', 'privacy', 'account', 'other'))
);
--> statement-breakpoint
ALTER TABLE "cards" DROP CONSTRAINT "cards_owner_check";--> statement-breakpoint
ALTER TABLE "invites" DROP CONSTRAINT "invites_used_pair";--> statement-breakpoint
ALTER TABLE "invites" DROP CONSTRAINT "invites_used_by_users_id_fk";
--> statement-breakpoint
ALTER TABLE "invites" DROP CONSTRAINT "invites_inviter_user_id_users_id_fk";
--> statement-breakpoint
ALTER TABLE "peer_errands" ADD COLUMN "requester_title" text;--> statement-breakpoint
ALTER TABLE "peer_errands" ADD COLUMN "responder_title" text;--> statement-breakpoint
ALTER TABLE "peer_errands" ADD COLUMN "requester_archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "peer_errands" ADD COLUMN "responder_archived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "peer_errands" ADD COLUMN "requester_deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "peer_errands" ADD COLUMN "responder_deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "peer_errands" ADD COLUMN "allow_quote" text;--> statement-breakpoint
ALTER TABLE "pickles" ADD COLUMN "speech_style" text DEFAULT 'polite' NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "cancel_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "allow_quote" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "country" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "deleting_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "notify_all" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "invite_level" text DEFAULT 'stranger' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "phonebook_level" text DEFAULT 'stranger' NOT NULL;--> statement-breakpoint
ALTER TABLE "contact_group_members" ADD CONSTRAINT "contact_group_members_group_id_contact_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."contact_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_group_members" ADD CONSTRAINT "contact_group_members_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_groups" ADD CONSTRAINT "contact_groups_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contact_group_members_contact_idx" ON "contact_group_members" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "reports_user_idx" ON "reports" USING btree ("user_id","created_at");--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_used_by_users_id_fk" FOREIGN KEY ("used_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_inviter_user_id_users_id_fk" FOREIGN KEY ("inviter_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_owner_check" CHECK (num_nonnulls("cards"."task_id", "cards"."peer_errand_id", "cards"."action_id", "cards"."briefing_run_id") = CASE WHEN "cards"."bundle_ref" LIKE 'screen-card@%' THEN 0 ELSE 1 END);--> statement-breakpoint
ALTER TABLE "pickles" ADD CONSTRAINT "pickles_speech_style_check" CHECK ("pickles"."speech_style" IN ('polite', 'casual'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_default_level_check" CHECK ("users"."invite_level" IN ('stranger', 'acquaintance', 'close', 'all') AND "users"."phonebook_level" IN ('stranger', 'acquaintance', 'close', 'all'));