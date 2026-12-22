CREATE TABLE "permission_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"call_id" text NOT NULL,
	"emoji" text NOT NULL,
	"title" text NOT NULL,
	"rows" jsonb NOT NULL,
	"options" jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"option_id" text,
	"answer_text" text,
	"answered_by" text,
	"answered_at" timestamp with time zone,
	"hold_until" timestamp with time zone NOT NULL,
	"container_released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "permission_requests_status_check" CHECK ("permission_requests"."status" IN ('open', 'answered')),
	CONSTRAINT "permission_requests_answered_by_check" CHECK ("permission_requests"."answered_by" IN ('button', 'chat'))
);
--> statement-breakpoint
CREATE TABLE "permission_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"no" integer NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "permission_rules_user_no_key" UNIQUE("user_id","no")
);
--> statement-breakpoint
ALTER TABLE "cards" DROP CONSTRAINT "cards_task_id_unique";--> statement-breakpoint
ALTER TABLE "tasks" DROP CONSTRAINT "tasks_status_check";--> statement-breakpoint
ALTER TABLE "cards" ADD COLUMN "request_id" uuid;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "resume" jsonb;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "notify_task_done" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "permission_requests" ADD CONSTRAINT "permission_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_requests" ADD CONSTRAINT "permission_requests_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD CONSTRAINT "permission_rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "permission_requests_open_task_key" ON "permission_requests" USING btree ("task_id") WHERE "permission_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "permission_requests_user_status_idx" ON "permission_requests" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "permission_requests_task_idx" ON "permission_requests" USING btree ("task_id");--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_request_id_permission_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."permission_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cards_task_card_key" ON "cards" USING btree ("task_id") WHERE "cards"."request_id" IS NULL;--> statement-breakpoint
ALTER TABLE "cards" ADD CONSTRAINT "cards_request_id_unique" UNIQUE("request_id");--> statement-breakpoint
ALTER TABLE "pickles" ADD CONSTRAINT "pickles_autonomy_check" CHECK ("pickles"."autonomy" IN ('ask_always', 'ask_irreversible', 'ask_when_needed'));--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_status_check" CHECK ("tasks"."status" IN ('queued', 'provisioning', 'running', 'awaiting_permission', 'succeeded', 'failed'));