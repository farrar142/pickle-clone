CREATE TABLE "calendar_devices" (
	"device_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state" text DEFAULT 'open' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"answered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "device_requests_state_check" CHECK ("device_requests"."state" IN ('open', 'done', 'failed', 'expired'))
);
--> statement-breakpoint
CREATE TABLE "phonebook_deleted" (
	"user_id" uuid NOT NULL,
	"hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phonebook_deleted_user_id_hash_pk" PRIMARY KEY("user_id","hash")
);
--> statement-breakpoint
CREATE TABLE "phonebook_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid,
	"external_id" text,
	"name" text NOT NULL,
	"numbers" text NOT NULL,
	"alias" text,
	"sync_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "phonebook_syncs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"total" integer NOT NULL,
	"partial" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "upload_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"size" bigint NOT NULL,
	"object_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "upload_reservations_user_client_key" UNIQUE("user_id","client_id")
);
--> statement-breakpoint
ALTER TABLE "pending_actions" DROP CONSTRAINT "pending_actions_kind_check";--> statement-breakpoint
ALTER TABLE "phone_calls" DROP CONSTRAINT "phone_calls_number_source_check";--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "message_id" uuid;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "client_id" text;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "thumbnail_key" text;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "extracted_key" text;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN "phonebook_entry_id" uuid;--> statement-breakpoint
ALTER TABLE "calendar_devices" ADD CONSTRAINT "calendar_devices_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_devices" ADD CONSTRAINT "calendar_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_requests" ADD CONSTRAINT "device_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "device_requests" ADD CONSTRAINT "device_requests_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phonebook_deleted" ADD CONSTRAINT "phonebook_deleted_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phonebook_entries" ADD CONSTRAINT "phonebook_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phonebook_syncs" ADD CONSTRAINT "phonebook_syncs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_reservations" ADD CONSTRAINT "upload_reservations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_devices_user_idx" ON "calendar_devices" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "device_requests_user_idx" ON "device_requests" USING btree ("user_id","state");--> statement-breakpoint
CREATE INDEX "phonebook_entries_user_idx" ON "phonebook_entries" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "phonebook_entries_external_key" ON "phonebook_entries" USING btree ("user_id","device_id","external_id") WHERE "phonebook_entries"."external_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "phonebook_syncs_user_idx" ON "phonebook_syncs" USING btree ("user_id","device_id");--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD CONSTRAINT "phone_calls_phonebook_entry_id_phonebook_entries_id_fk" FOREIGN KEY ("phonebook_entry_id") REFERENCES "public"."phonebook_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "artifacts_user_client_key" ON "artifacts" USING btree ("user_id","client_id") WHERE "artifacts"."client_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "artifacts_message_idx" ON "artifacts" USING btree ("message_id");--> statement-breakpoint
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_kind_check" CHECK ("pending_actions"."kind" IN ('connect', 'calendar_add', 'calendar_change', 'calendar_delete', 'phone_call', 'automation_offer'));--> statement-breakpoint
ALTER TABLE "phone_calls" ADD CONSTRAINT "phone_calls_number_source_check" CHECK ("phone_calls"."number_source" IN ('user', 'web', 'phonebook'));