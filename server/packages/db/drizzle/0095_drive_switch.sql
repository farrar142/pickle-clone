ALTER TABLE "connections" ADD COLUMN "drive_on" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
UPDATE "connections" SET "drive_on" = true WHERE "granted"->>'drive' = 'true';
