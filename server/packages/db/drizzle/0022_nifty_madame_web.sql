ALTER TABLE "messages" ADD COLUMN "outside_at" bigint;--> statement-breakpoint
ALTER TABLE "permission_rules" ADD COLUMN "outside_at" bigint;--> statement-breakpoint
ALTER TABLE "schedules" ADD COLUMN "outside_at" bigint;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "outside_at" bigint;
--> statement-breakpoint
UPDATE "messages" SET "outside_at" = (extract(epoch from now()) * 1000)::bigint WHERE "tainted";
--> statement-breakpoint
UPDATE "permission_rules" SET "outside_at" = (extract(epoch from now()) * 1000)::bigint WHERE "tainted";
--> statement-breakpoint
UPDATE "schedules" SET "outside_at" = (extract(epoch from now()) * 1000)::bigint WHERE "tainted";
--> statement-breakpoint
UPDATE "tasks" SET "outside_at" = (extract(epoch from now()) * 1000)::bigint WHERE "tainted";
