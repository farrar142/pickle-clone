ALTER TABLE "mcp_connections" ADD COLUMN "peer_share" text DEFAULT 'never' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "phone_contacts_share" text DEFAULT 'never' NOT NULL;--> statement-breakpoint
ALTER TABLE "mcp_connections" ADD CONSTRAINT "mcp_connections_peer_share_check" CHECK ("mcp_connections"."peer_share" IN ('never', 'by_level'));--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_phone_contacts_share_check" CHECK ("users"."phone_contacts_share" IN ('never', 'by_level'));