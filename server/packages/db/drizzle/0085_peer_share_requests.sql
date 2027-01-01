CREATE TABLE "connection_requests" (
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connection_requests_user_id_name_pk" PRIMARY KEY("user_id","name"),
	CONSTRAINT "connection_requests_name_check" CHECK (length("connection_requests"."name") BETWEEN 1 AND 50)
);
--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD COLUMN "peer_share" text DEFAULT 'never' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "phone_contacts_share" text DEFAULT 'never' NOT NULL;--> statement-breakpoint
ALTER TABLE "connection_requests" ADD CONSTRAINT "connection_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD CONSTRAINT "mcp_connections_peer_share_check" CHECK ("mcp_connections"."peer_share" IN ('never', 'by_level'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_phone_contacts_share_check" CHECK ("users"."phone_contacts_share" IN ('never', 'by_level'));