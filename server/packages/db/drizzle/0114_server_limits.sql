CREATE TABLE "server_limits" (
	"id" integer PRIMARY KEY NOT NULL,
	"revision" integer DEFAULT 0 NOT NULL,
	"saved" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "server_limits_single_check" CHECK ("server_limits"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "permission_requests" ADD COLUMN "takeover_drive_seconds" integer;