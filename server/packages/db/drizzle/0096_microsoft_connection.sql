ALTER TABLE "connections" DROP CONSTRAINT "connections_provider_check";--> statement-breakpoint
ALTER TABLE "connect_flows" ADD COLUMN "provider" text DEFAULT 'google' NOT NULL;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_provider_check" CHECK ("connections"."provider" IN ('google', 'microsoft', 'naver'));