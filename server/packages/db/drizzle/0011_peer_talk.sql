CREATE TABLE "blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"peer_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blocks_user_peer_key" UNIQUE("user_id","peer_user_id")
);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"peer_user_id" uuid NOT NULL,
	"alias" text NOT NULL,
	"level" text DEFAULT 'stranger' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"muted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contacts_user_peer_key" UNIQUE("user_id","peer_user_id"),
	CONSTRAINT "contacts_level_check" CHECK ("contacts"."level" IN ('stranger', 'acquaintance', 'close', 'all')),
	CONSTRAINT "contacts_self_check" CHECK ("contacts"."user_id" <> "contacts"."peer_user_id")
);
--> statement-breakpoint
CREATE TABLE "facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"text" text NOT NULL,
	"category" text NOT NULL,
	"min_level" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "facts_category_check" CHECK ("facts"."category" IN ('general', 'hobby', 'schedule', 'place', 'health', 'money', 'relationship', 'belief', 'other')),
	CONSTRAINT "facts_level_check" CHECK ("facts"."min_level" IN ('stranger', 'acquaintance', 'close', 'all')),
	CONSTRAINT "facts_sensitive_check" CHECK ("facts"."category" IN ('general', 'hobby', 'schedule', 'place') OR "facts"."min_level" = 'all')
);
--> statement-breakpoint
CREATE TABLE "never_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "peer_errands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requester_id" uuid NOT NULL,
	"responder_id" uuid NOT NULL,
	"quote" text NOT NULL,
	"state" text NOT NULL,
	"closed_reason" text,
	"turn_user_id" uuid NOT NULL,
	"n" integer DEFAULT 0 NOT NULL,
	"step" integer DEFAULT 0 NOT NULL,
	"model_messages" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp with time zone,
	"no_redeliver" boolean DEFAULT false NOT NULL,
	"reminded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"wait_until" timestamp with time zone,
	CONSTRAINT "peer_errands_state_check" CHECK ("peer_errands"."state" IN ('held', 'active', 'waiting_owner', 'closed')),
	CONSTRAINT "peer_errands_reason_check" CHECK ("peer_errands"."closed_reason" IN ('done', 'agreed', 'declined', 'cancelled', 'expired', 'limit', 'failed')),
	CONSTRAINT "peer_errands_closed_pair" CHECK (("peer_errands"."state" = 'closed') = ("peer_errands"."closed_reason" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "peer_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"errand_id" uuid NOT NULL,
	"n" integer NOT NULL,
	"sender_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "peer_messages_errand_n_key" UNIQUE("errand_id","n"),
	CONSTRAINT "peer_messages_kind_check" CHECK ("peer_messages"."kind" IN ('model', 'fixed'))
);
--> statement-breakpoint
CREATE TABLE "peer_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"errand_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"kind" text NOT NULL,
	"target_user_id" uuid,
	"starts_at" timestamp with time zone,
	"place" text,
	"memo" text,
	"rows" jsonb,
	"requester_answer" text,
	"responder_answer" text,
	"reject_text" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"requester_hidden_at" timestamp with time zone,
	"responder_hidden_at" timestamp with time zone,
	CONSTRAINT "peer_proposals_errand_version_key" UNIQUE("errand_id","version"),
	CONSTRAINT "peer_proposals_kind_check" CHECK ("peer_proposals"."kind" IN ('appointment', 'action')),
	CONSTRAINT "peer_proposals_status_check" CHECK ("peer_proposals"."status" IN ('open', 'agreed', 'rejected', 'void', 'expired', 'cancelled')),
	CONSTRAINT "peer_proposals_shape_check" CHECK (CASE WHEN "peer_proposals"."kind" = 'appointment' THEN "peer_proposals"."starts_at" IS NOT NULL ELSE "peer_proposals"."rows" IS NOT NULL AND "peer_proposals"."target_user_id" IS NOT NULL END)
);
--> statement-breakpoint
CREATE TABLE "peer_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"errand_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"question" text NOT NULL,
	"answer" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "peer_questions_status_check" CHECK ("peer_questions"."status" IN ('open', 'answered', 'declined', 'void', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "peer_usage" (
	"user_id" uuid NOT NULL,
	"peer_user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"model_turns" integer DEFAULT 0 NOT NULL,
	"alerts" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "peer_usage_user_id_peer_user_id_day_pk" PRIMARY KEY("user_id","peer_user_id","day")
);
--> statement-breakpoint
ALTER TABLE "cards" ALTER COLUMN "task_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "user_id" uuid;--> statement-breakpoint
UPDATE "cards" SET "user_id" = "tasks"."user_id" FROM "tasks" WHERE "tasks"."id" = "cards"."task_id";--> statement-breakpoint
ALTER TABLE "cards" ALTER COLUMN "user_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "peer_errand_id" uuid;--> statement-breakpoint
ALTER TABLE "pickles" ADD COLUMN "contact_id" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "peer_errand_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "notify_peer" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "share_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_peer_user_id_users_id_fk" FOREIGN KEY ("peer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_peer_user_id_users_id_fk" FOREIGN KEY ("peer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facts" ADD CONSTRAINT "facts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "never_items" ADD CONSTRAINT "never_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_errands" ADD CONSTRAINT "peer_errands_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_errands" ADD CONSTRAINT "peer_errands_responder_id_users_id_fk" FOREIGN KEY ("responder_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_errands" ADD CONSTRAINT "peer_errands_turn_user_id_users_id_fk" FOREIGN KEY ("turn_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_messages" ADD CONSTRAINT "peer_messages_errand_id_peer_errands_id_fk" FOREIGN KEY ("errand_id") REFERENCES "public"."peer_errands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_messages" ADD CONSTRAINT "peer_messages_sender_id_users_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_proposals" ADD CONSTRAINT "peer_proposals_errand_id_peer_errands_id_fk" FOREIGN KEY ("errand_id") REFERENCES "public"."peer_errands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_proposals" ADD CONSTRAINT "peer_proposals_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_proposals" ADD CONSTRAINT "peer_proposals_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_questions" ADD CONSTRAINT "peer_questions_errand_id_peer_errands_id_fk" FOREIGN KEY ("errand_id") REFERENCES "public"."peer_errands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_questions" ADD CONSTRAINT "peer_questions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_usage" ADD CONSTRAINT "peer_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_usage" ADD CONSTRAINT "peer_usage_peer_user_id_users_id_fk" FOREIGN KEY ("peer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contacts_peer_idx" ON "contacts" USING btree ("peer_user_id");--> statement-breakpoint
CREATE INDEX "facts_user_idx" ON "facts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "never_items_user_idx" ON "never_items" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "peer_errands_requester_idx" ON "peer_errands" USING btree ("requester_id","created_at");--> statement-breakpoint
CREATE INDEX "peer_errands_responder_idx" ON "peer_errands" USING btree ("responder_id","created_at");--> statement-breakpoint
CREATE INDEX "peer_errands_state_idx" ON "peer_errands" USING btree ("state");--> statement-breakpoint
CREATE INDEX "peer_questions_errand_idx" ON "peer_questions" USING btree ("errand_id");--> statement-breakpoint
CREATE INDEX "peer_questions_user_status_idx" ON "peer_questions" USING btree ("user_id","status");--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_peer_errand_id_peer_errands_id_fk" FOREIGN KEY ("peer_errand_id") REFERENCES "public"."peer_errands"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_peer_errand_id_peer_errands_id_fk" FOREIGN KEY ("peer_errand_id") REFERENCES "public"."peer_errands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cards_peer_card_key" ON "cards" USING btree ("peer_errand_id","user_id",split_part("bundle_ref", '@', 1)) WHERE "cards"."peer_errand_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "cards_user_idx" ON "cards" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "pickles" ADD CONSTRAINT "pickles_contact_id_unique" UNIQUE("contact_id");--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_owner_check" CHECK (("cards"."task_id" IS NULL) <> ("cards"."peer_errand_id" IS NULL));