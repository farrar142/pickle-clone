CREATE TABLE "automation_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"automation_id" uuid NOT NULL,
	"dedupe_key" text NOT NULL,
	"thread_key" text,
	"status" text DEFAULT 'new' NOT NULL,
	"summary" text,
	"event_at" timestamp with time zone,
	"run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_events_run_id_unique" UNIQUE("run_id"),
	CONSTRAINT "automation_events_dedupe_key" UNIQUE("automation_id","dedupe_key"),
	CONSTRAINT "automation_events_status_check" CHECK ("automation_events"."status" IN ('new', 'delivered', 'held', 'skipped'))
);
--> statement-breakpoint
CREATE TABLE "automation_usage" (
	"user_id" uuid NOT NULL,
	"automation_id" uuid,
	"day" date NOT NULL,
	"kind" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "automation_usage_key" UNIQUE NULLS NOT DISTINCT("user_id","automation_id","day","kind"),
	CONSTRAINT "automation_usage_kind_check" CHECK ("automation_usage"."kind" IN ('judge', 'mail', 'extract', 'card', 'notice', 'computer'))
);
--> statement-breakpoint
CREATE TABLE "automations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"title" text NOT NULL,
	"instruction" text NOT NULL,
	"trigger" jsonb NOT NULL,
	"action" text NOT NULL,
	"options" jsonb NOT NULL,
	"state" text DEFAULT 'on' NOT NULL,
	"paused_reason" text,
	"waiting" text,
	"version" integer DEFAULT 0 NOT NULL,
	"baseline_at" timestamp with time zone,
	"next_check_at" timestamp with time zone,
	"lease_until" timestamp with time zone,
	"method" text,
	"watch_state" jsonb,
	"failures" integer DEFAULT 0 NOT NULL,
	"tainted" boolean DEFAULT false NOT NULL,
	"outside_at" bigint,
	"login_task_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "automations_action_check" CHECK ("automations"."action" IN ('notify', 'event_card', 'task')),
	CONSTRAINT "automations_state_check" CHECK ("automations"."state" IN ('on', 'paused', 'ended'))
);
--> statement-breakpoint
CREATE TABLE "held_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"ref_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "held_notices_ref_key" UNIQUE("kind","ref_id"),
	CONSTRAINT "held_notices_kind_check" CHECK ("held_notices"."kind" IN ('event', 'run', 'request'))
);
--> statement-breakpoint
CREATE TABLE "login_blocks" (
	"user_id" uuid NOT NULL,
	"item_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "login_blocks_user_id_item_id_pk" PRIMARY KEY("user_id","item_id")
);
--> statement-breakpoint
ALTER TABLE "schedule_runs" ALTER COLUMN "schedule_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "watch_lease_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD COLUMN "automation_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "chat_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "automation_events" ADD CONSTRAINT "automation_events_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_events" ADD CONSTRAINT "automation_events_run_id_schedule_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."schedule_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_usage" ADD CONSTRAINT "automation_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_usage" ADD CONSTRAINT "automation_usage_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automations" ADD CONSTRAINT "automations_login_task_id_tasks_id_fk" FOREIGN KEY ("login_task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "held_notices" ADD CONSTRAINT "held_notices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_blocks" ADD CONSTRAINT "login_blocks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "login_blocks" ADD CONSTRAINT "login_blocks_item_id_vault_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."vault_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "automation_events_new_idx" ON "automation_events" USING btree ("created_at") WHERE "automation_events"."status" = 'new';--> statement-breakpoint
CREATE INDEX "automations_user_idx" ON "automations" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "automations_due_idx" ON "automations" USING btree ("next_check_at") WHERE "automations"."state" = 'on' AND "automations"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "held_notices_user_idx" ON "held_notices" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD CONSTRAINT "schedule_runs_automation_id_automations_id_fk" FOREIGN KEY ("automation_id") REFERENCES "public"."automations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "schedule_runs_automation_idx" ON "schedule_runs" USING btree ("automation_id") WHERE "schedule_runs"."automation_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD CONSTRAINT "schedule_runs_owner_check" CHECK (("schedule_runs"."schedule_id" IS NULL) <> ("schedule_runs"."automation_id" IS NULL));