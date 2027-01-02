-- MCP 서버의 OAuth 를 끝내는 연결 작업(명세 23 §6). 작업에 묶인 흐름은 앱 세션이 없다.
ALTER TABLE "mcp_flows" ALTER COLUMN "session_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_flows" ALTER COLUMN "app_challenge" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_flows" ADD COLUMN "task_id" uuid;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "mcp_server_id" text;--> statement-breakpoint
ALTER TABLE "mcp_flows" ADD CONSTRAINT "mcp_flows_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_flows" ADD CONSTRAINT "mcp_flows_owner_check" CHECK ("mcp_flows"."task_id" IS NOT NULL OR ("mcp_flows"."session_id" IS NOT NULL AND "mcp_flows"."app_challenge" IS NOT NULL));