CREATE TABLE "mcp_clients" (
	"server_id" text PRIMARY KEY NOT NULL,
	"registration" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"server_id" text NOT NULL,
	"key_record" jsonb,
	"bind" text,
	"status" text DEFAULT 'connected' NOT NULL,
	"tools" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_connections_user_server_key" UNIQUE("user_id","server_id"),
	CONSTRAINT "mcp_connections_status_check" CHECK ("mcp_connections"."status" IN ('connected', 'reconnect'))
);
--> statement-breakpoint
CREATE TABLE "mcp_flows" (
	"state" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"server_id" text NOT NULL,
	"issuer" text,
	"code_verifier" text NOT NULL,
	"app_challenge" text NOT NULL,
	"code" text,
	"ticket" text,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "mcp_flows_ticket_unique" UNIQUE("ticket")
);
--> statement-breakpoint
CREATE TABLE "memory_sources" (
	"memory_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	CONSTRAINT "memory_sources_memory_id_connection_id_pk" PRIMARY KEY("memory_id","connection_id")
);
--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "document" jsonb;--> statement-breakpoint
ALTER TABLE "connections" ADD COLUMN "peer_share" text DEFAULT 'never' NOT NULL;--> statement-breakpoint
ALTER TABLE "memories" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "reply_to" uuid;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "rewound_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD CONSTRAINT "mcp_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_flows" ADD CONSTRAINT "mcp_flows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_flows" ADD CONSTRAINT "mcp_flows_session_id_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_sources" ADD CONSTRAINT "memory_sources_memory_id_memories_id_fk" FOREIGN KEY ("memory_id") REFERENCES "public"."memories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "memory_sources" ADD CONSTRAINT "memory_sources_connection_id_connections_id_fk" FOREIGN KEY ("connection_id") REFERENCES "public"."connections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_flows_user_idx" ON "mcp_flows" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "memory_sources_connection_idx" ON "memory_sources" USING btree ("connection_id");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_reply_to_messages_id_fk" FOREIGN KEY ("reply_to") REFERENCES "public"."messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "messages_reply_to_idx" ON "messages" USING btree ("reply_to") WHERE "messages"."reply_to" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_peer_share_check" CHECK ("connections"."peer_share" IN ('never', 'by_level'));