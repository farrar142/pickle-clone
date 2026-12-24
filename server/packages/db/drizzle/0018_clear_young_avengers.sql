CREATE TABLE "pc_commands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"pc_id" uuid NOT NULL,
	"task_id" uuid,
	"seq" integer NOT NULL,
	"tool" text NOT NULL,
	"detail" text NOT NULL,
	"outcome" text NOT NULL,
	"exit_code" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pc_commands_outcome_check" CHECK ("pc_commands"."outcome" IN ('ran', 'approved', 'rejected', 'blocked', 'failed'))
);
--> statement-breakpoint
ALTER TABLE "permission_requests" DROP CONSTRAINT "permission_requests_kind_check";--> statement-breakpoint
ALTER TABLE "permission_requests" ADD COLUMN "pc" jsonb;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "pc_task" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "pc_id" uuid;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "tainted" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "pc_read" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "pc_commands" ADD CONSTRAINT "pc_commands_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pc_commands" ADD CONSTRAINT "pc_commands_pc_id_pcs_id_fk" FOREIGN KEY ("pc_id") REFERENCES "public"."pcs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pc_commands" ADD CONSTRAINT "pc_commands_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pc_commands_pc_idx" ON "pc_commands" USING btree ("pc_id","created_at");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_pc_id_pcs_id_fk" FOREIGN KEY ("pc_id") REFERENCES "public"."pcs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_requests" ADD CONSTRAINT "permission_requests_pc_pair" CHECK (("permission_requests"."kind" = 'pc') = ("permission_requests"."pc" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "permission_requests" ADD CONSTRAINT "permission_requests_kind_check" CHECK ("permission_requests"."kind" IN ('permission', 'vault', 'takeover', 'pc'));