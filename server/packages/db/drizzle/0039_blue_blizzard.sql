CREATE TABLE "phone_blocks" (
	"number_hash" text PRIMARY KEY NOT NULL,
	"evidence" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "phone_inbound" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"sip_call_id" text NOT NULL,
	"phone_call_id" uuid,
	"number" text,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "phone_inbound_sip_call_id_unique" UNIQUE("sip_call_id")
);
--> statement-breakpoint
CREATE TABLE "phone_inbound_lines" (
	"inbound_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"speaker" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phone_inbound_lines_inbound_id_seq_pk" PRIMARY KEY("inbound_id","seq"),
	CONSTRAINT "phone_inbound_lines_speaker_check" CHECK ("phone_inbound_lines"."speaker" IN ('pickle', 'other'))
);
--> statement-breakpoint
CREATE TABLE "phone_usage" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"call_id" uuid NOT NULL,
	"phone_call_id" uuid,
	"direction" text NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"dialed_at" timestamp with time zone,
	"answered_at" timestamp with time zone,
	"reserved_minutes" integer NOT NULL,
	"billed_minutes" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"settled_at" timestamp with time zone,
	CONSTRAINT "phone_usage_call_id_unique" UNIQUE("call_id"),
	CONSTRAINT "phone_usage_direction_check" CHECK ("phone_usage"."direction" IN ('outbound', 'inbound'))
);
--> statement-breakpoint
CREATE TABLE "user_phone" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"key_id" text NOT NULL,
	"record" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "calls" DROP CONSTRAINT "calls_kind_check";--> statement-breakpoint
ALTER TABLE "phone_calls" DROP CONSTRAINT "phone_calls_status_check";--> statement-breakpoint
ALTER TABLE "calls" ALTER COLUMN "user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN "existing" jsonb;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN "number" text;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN "number_source" text;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN "source_url" text;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN "source_title" text;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN "share_number" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN "number_hash" text;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN "scheduled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN "dialed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD COLUMN "connected_seconds" integer;--> statement-breakpoint
ALTER TABLE "phone_inbound" ADD CONSTRAINT "phone_inbound_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_inbound" ADD CONSTRAINT "phone_inbound_phone_call_id_phone_calls_id_fk" FOREIGN KEY ("phone_call_id") REFERENCES "public"."phone_calls"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_inbound_lines" ADD CONSTRAINT "phone_inbound_lines_inbound_id_phone_inbound_id_fk" FOREIGN KEY ("inbound_id") REFERENCES "public"."phone_inbound"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_usage" ADD CONSTRAINT "phone_usage_phone_call_id_phone_calls_id_fk" FOREIGN KEY ("phone_call_id") REFERENCES "public"."phone_calls"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_phone" ADD CONSTRAINT "user_phone_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "phone_inbound_user_idx" ON "phone_inbound" USING btree ("user_id","started_at");--> statement-breakpoint
CREATE INDEX "phone_usage_period_idx" ON "phone_usage" USING btree ("period_start","direction");--> statement-breakpoint
CREATE INDEX "phone_usage_unsettled_idx" ON "phone_usage" USING btree ("created_at") WHERE "phone_usage"."settled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "phone_calls_number_idx" ON "phone_calls" USING btree ("number_hash","dialed_at") WHERE "phone_calls"."dialed_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_user_check" CHECK ("calls"."user_id" IS NOT NULL OR "calls"."kind" = 'inbound');--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_kind_check" CHECK ("calls"."kind" IN ('user', 'phone', 'inbound'));--> statement-breakpoint
ALTER TABLE "phone_calls" ADD CONSTRAINT "phone_calls_kind_check" CHECK ("phone_calls"."kind" IN ('book', 'change', 'cancel', 'ask', 'tell'));--> statement-breakpoint
ALTER TABLE "phone_calls" ADD CONSTRAINT "phone_calls_number_source_check" CHECK ("phone_calls"."number_source" IN ('user', 'web'));--> statement-breakpoint
ALTER TABLE "phone_calls" ADD CONSTRAINT "phone_calls_status_check" CHECK ("phone_calls"."status" IN ('awaiting_approval', 'scheduled', 'queued', 'calling', 'dialing', 'active', 'waiting_owner', 'completed', 'no_answer', 'declined', 'failed', 'cancelled'));