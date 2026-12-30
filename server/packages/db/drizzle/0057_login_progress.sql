ALTER TABLE "devices" ADD COLUMN "task_progress" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "permission_requests" ADD COLUMN "choice" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "notify_progress" boolean DEFAULT true NOT NULL;