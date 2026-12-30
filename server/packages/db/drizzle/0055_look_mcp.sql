CREATE TABLE "mcp_device_flows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"server_id" text NOT NULL,
	"action_id" uuid,
	"device_code" text NOT NULL,
	"user_code" text NOT NULL,
	"verification_uri" text NOT NULL,
	"interval_seconds" integer NOT NULL,
	"round" integer DEFAULT 0 NOT NULL,
	"oauth" jsonb NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_user_servers" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"auth" text,
	"allowed" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_user_servers_user_url_key" UNIQUE("user_id","url"),
	CONSTRAINT "mcp_user_servers_auth_check" CHECK ("mcp_user_servers"."auth" IN ('none', 'device', 'oauth', 'token'))
);
--> statement-breakpoint
ALTER TABLE "pending_actions" DROP CONSTRAINT "pending_actions_kind_check";--> statement-breakpoint
ALTER TABLE "pickles" ADD COLUMN "look" jsonb;--> statement-breakpoint
ALTER TABLE "mcp_device_flows" ADD CONSTRAINT "mcp_device_flows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_device_flows" ADD CONSTRAINT "mcp_device_flows_action_id_pending_actions_id_fk" FOREIGN KEY ("action_id") REFERENCES "public"."pending_actions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_user_servers" ADD CONSTRAINT "mcp_user_servers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_device_flows_user_idx" ON "mcp_device_flows" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_kind_check" CHECK ("pending_actions"."kind" IN ('connect', 'calendar_add', 'calendar_change', 'calendar_delete', 'phone_call', 'automation_offer', 'mcp_add'));