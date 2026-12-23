CREATE TABLE "connect_flows" (
	"state" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"connection_id" uuid,
	"code_verifier" text NOT NULL,
	"app_challenge" text NOT NULL,
	"code" text,
	"ticket" text,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "connect_flows_ticket_unique" UNIQUE("ticket")
);
--> statement-breakpoint
CREATE TABLE "connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"account_email" text NOT NULL,
	"account_key" text NOT NULL,
	"mail_on" boolean DEFAULT false NOT NULL,
	"calendar_on" boolean DEFAULT false NOT NULL,
	"granted" jsonb,
	"key_record" jsonb,
	"bind" text,
	"status" text DEFAULT 'connected' NOT NULL,
	"cursors" jsonb,
	"next_sync_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connections_account_key_unique" UNIQUE("account_key"),
	CONSTRAINT "connections_provider_check" CHECK ("connections"."provider" IN ('google', 'naver')),
	CONSTRAINT "connections_status_check" CHECK ("connections"."status" IN ('connected', 'reconnect', 'disconnecting'))
);
--> statement-breakpoint
CREATE TABLE "explore_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"group" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"message" text NOT NULL,
	"created_on" date NOT NULL,
	"dismissed_at" timestamp with time zone,
	"text_key" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"text_hash" text NOT NULL,
	"source" text NOT NULL,
	"connection_id" uuid,
	"observed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "pending_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"payload" jsonb NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"task_id" uuid,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_actions_kind_check" CHECK ("pending_actions"."kind" IN ('connect', 'calendar_add')),
	CONSTRAINT "pending_actions_state_check" CHECK ("pending_actions"."state" IN ('open', 'approved', 'done', 'failed', 'dismissed', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "schedule_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"schedule_id" uuid NOT NULL,
	"slot" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"task_id" uuid,
	"summary" text,
	"deliver_at" timestamp with time zone,
	"heartbeat_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "schedule_runs_slot_key" UNIQUE("schedule_id","slot"),
	CONSTRAINT "schedule_runs_status_check" CHECK ("schedule_runs"."status" IN ('queued', 'running', 'delivering', 'waiting', 'succeeded', 'failed', 'skipped', 'missed', 'cancelled', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"made_by" text NOT NULL,
	"title" text NOT NULL,
	"instruction" text DEFAULT '' NOT NULL,
	"rule" jsonb NOT NULL,
	"anchor_day" integer,
	"next_at" timestamp with time zone,
	"state" text DEFAULT 'on' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"target" jsonb,
	"expires_at" timestamp with time zone,
	"failures" integer DEFAULT 0 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "schedules_kind_check" CHECK ("schedules"."kind" IN ('task', 'briefing', 'check_reply', 'reminder')),
	CONSTRAINT "schedules_made_by_check" CHECK ("schedules"."made_by" IN ('user', 'pickle')),
	CONSTRAINT "schedules_state_check" CHECK ("schedules"."state" IN ('on', 'paused', 'ended'))
);
--> statement-breakpoint
CREATE TABLE "sync_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"connection_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"pending_ids" jsonb,
	"total" integer DEFAULT 0 NOT NULL,
	"done" integer DEFAULT 0 NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sync_jobs_status_check" CHECK ("sync_jobs"."status" IN ('queued', 'reading', 'stopped', 'done', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "cards" DROP CONSTRAINT "cards_owner_check";--> statement-breakpoint
ALTER TABLE "permission_requests" DROP CONSTRAINT "permission_requests_answered_by_check";--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "action_id" uuid;--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "briefing_run_id" uuid;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "schedule_run_id" uuid;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "timezone" text DEFAULT 'Asia/Seoul' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "briefing_state" text;--> statement-breakpoint
ALTER TABLE "connect_flows" ADD CONSTRAINT "connect_flows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connect_flows" ADD CONSTRAINT "connect_flows_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "explore_cards" ADD CONSTRAINT "explore_cards_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD CONSTRAINT "schedule_runs_schedule_id_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."schedules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedule_runs" ADD CONSTRAINT "schedule_runs_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_jobs" ADD CONSTRAINT "sync_jobs_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "connections_user_idx" ON "connections" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "explore_cards_user_idx" ON "explore_cards" USING btree ("user_id","created_on");--> statement-breakpoint
CREATE INDEX "memories_user_idx" ON "memories" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "pending_actions_user_idx" ON "pending_actions" USING btree ("user_id","state");--> statement-breakpoint
CREATE INDEX "schedules_user_idx" ON "schedules" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "schedules_due_idx" ON "schedules" USING btree ("next_at") WHERE "schedules"."state" = 'on' AND "schedules"."deleted_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "schedules_one_briefing_key" ON "schedules" USING btree ("user_id") WHERE "schedules"."kind" = 'briefing' AND "schedules"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "sync_jobs_connection_idx" ON "sync_jobs" USING btree ("connection_id");--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_action_id_pending_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."pending_actions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_briefing_run_id_schedule_runs_id_fk" FOREIGN KEY ("briefing_run_id") REFERENCES "public"."schedule_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_schedule_run_id_schedule_runs_id_fk" FOREIGN KEY ("schedule_run_id") REFERENCES "public"."schedule_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_owner_check" CHECK (num_nonnulls("cards"."task_id", "cards"."peer_errand_id", "cards"."action_id", "cards"."briefing_run_id") = 1);--> statement-breakpoint
ALTER TABLE "permission_requests" ADD CONSTRAINT "permission_requests_answered_by_check" CHECK ("permission_requests"."answered_by" IN ('button', 'chat', 'app', 'expired'));