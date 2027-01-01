CREATE TABLE "finance_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"item_id" text NOT NULL,
	"institution" text NOT NULL,
	"key_record" jsonb NOT NULL,
	"status" text DEFAULT 'connected' NOT NULL,
	"accounts" jsonb NOT NULL,
	"peer_share" text DEFAULT 'never' NOT NULL,
	"unlink_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "finance_connections_item_key" UNIQUE("user_id","provider","item_id"),
	CONSTRAINT "finance_connections_status_check" CHECK ("finance_connections"."status" IN ('connected', 'reconnect', 'disconnecting')),
	CONSTRAINT "finance_connections_peer_share_check" CHECK ("finance_connections"."peer_share" IN ('never', 'by_level'))
);
--> statement-breakpoint
CREATE TABLE "finance_flows" (
	"state" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"app_challenge" text NOT NULL,
	"platform" text,
	"code" text,
	"ticket" text,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "finance_flows_ticket_unique" UNIQUE("ticket")
);
--> statement-breakpoint
ALTER TABLE "finance_connections" ADD CONSTRAINT "finance_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_flows" ADD CONSTRAINT "finance_flows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "finance_flows" ADD CONSTRAINT "finance_flows_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;