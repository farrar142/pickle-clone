CREATE TABLE "calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'starting' NOT NULL,
	"end_reason" text,
	"heartbeat_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "calls_kind_check" CHECK ("calls"."kind" IN ('user', 'phone')),
	CONSTRAINT "calls_status_check" CHECK ("calls"."status" IN ('starting', 'active', 'ended'))
);
--> statement-breakpoint
CREATE TABLE "phone_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"call_id" uuid,
	"from_call_id" uuid,
	"practice" boolean DEFAULT true NOT NULL,
	"contact_id" uuid,
	"label" text NOT NULL,
	"purpose" text NOT NULL,
	"terms" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"disclose" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text NOT NULL,
	"outcome" text,
	"result" jsonb,
	"title" text,
	"archived_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"queued_at" timestamp with time zone,
	"called_at" timestamp with time zone,
	"answered_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	CONSTRAINT "phone_calls_status_check" CHECK ("phone_calls"."status" IN ('awaiting_approval', 'queued', 'calling', 'active', 'waiting_owner', 'completed', 'no_answer', 'declined', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE TABLE "phone_lines" (
	"phone_call_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"speaker" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phone_lines_phone_call_id_seq_pk" PRIMARY KEY("phone_call_id","seq"),
	CONSTRAINT "phone_lines_speaker_check" CHECK ("phone_lines"."speaker" IN ('pickle', 'other'))
);
--> statement-breakpoint
CREATE TABLE "phone_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"phone_call_id" uuid NOT NULL,
	"question" text NOT NULL,
	"answer" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answered_at" timestamp with time zone,
	CONSTRAINT "phone_questions_status_check" CHECK ("phone_questions"."status" IN ('open', 'answered', 'expired'))
);
--> statement-breakpoint
ALTER TABLE "pickles" ADD COLUMN "voice" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "from_call_id" uuid;--> statement-breakpoint
ALTER TABLE "calls" ADD CONSTRAINT "calls_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD CONSTRAINT "phone_calls_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD CONSTRAINT "phone_calls_call_id_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."calls"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD CONSTRAINT "phone_calls_from_call_id_calls_id_fk" FOREIGN KEY ("from_call_id") REFERENCES "public"."calls"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_calls" ADD CONSTRAINT "phone_calls_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_lines" ADD CONSTRAINT "phone_lines_phone_call_id_phone_calls_id_fk" FOREIGN KEY ("phone_call_id") REFERENCES "public"."phone_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_questions" ADD CONSTRAINT "phone_questions_phone_call_id_phone_calls_id_fk" FOREIGN KEY ("phone_call_id") REFERENCES "public"."phone_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calls_user_idx" ON "calls" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "calls_open_idx" ON "calls" USING btree ("status") WHERE "calls"."status" <> 'ended';--> statement-breakpoint
CREATE UNIQUE INDEX "calls_one_open_user_key" ON "calls" USING btree ("user_id") WHERE "calls"."kind" = 'user' AND "calls"."status" <> 'ended';--> statement-breakpoint
CREATE INDEX "phone_calls_user_idx" ON "phone_calls" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "phone_questions_call_idx" ON "phone_questions" USING btree ("phone_call_id");--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_from_call_id_calls_id_fk" FOREIGN KEY ("from_call_id") REFERENCES "public"."calls"("id") ON DELETE set null ON UPDATE no action;