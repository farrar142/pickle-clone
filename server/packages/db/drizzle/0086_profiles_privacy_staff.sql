CREATE TABLE "account_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"public_id" text NOT NULL,
	"pronouns" text DEFAULT '' NOT NULL,
	"bio" text DEFAULT '' NOT NULL,
	"light_intro" text DEFAULT '' NOT NULL,
	"photo_key" text,
	"version" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "account_profiles_public_id_unique" UNIQUE("public_id")
);
--> statement-breakpoint
CREATE TABLE "follows" (
	"follower_id" uuid NOT NULL,
	"followee_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "follows_follower_id_followee_id_pk" PRIMARY KEY("follower_id","followee_id")
);
--> statement-breakpoint
CREATE TABLE "improvement_samples" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"text" text NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "staff_access_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"staff" text NOT NULL,
	"target_user_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pending_actions" DROP CONSTRAINT "pending_actions_kind_check";--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "sample_ok" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "sample_ok" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "improve_opt_in" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "account_profiles" ADD CONSTRAINT "account_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follows" ADD CONSTRAINT "follows_follower_id_users_id_fk" FOREIGN KEY ("follower_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "follows" ADD CONSTRAINT "follows_followee_id_users_id_fk" FOREIGN KEY ("followee_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "improvement_samples" ADD CONSTRAINT "improvement_samples_message_id_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "improvement_samples" ADD CONSTRAINT "improvement_samples_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "follows_followee_idx" ON "follows" USING btree ("followee_id");--> statement-breakpoint
CREATE INDEX "improvement_samples_user_idx" ON "improvement_samples" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "staff_access_logs_created_idx" ON "staff_access_logs" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "pending_actions" ADD CONSTRAINT "pending_actions_kind_check" CHECK ("pending_actions"."kind" IN ('connect', 'calendar_add', 'calendar_change', 'calendar_delete', 'mail_change', 'mail_send', 'phone_call', 'automation_offer', 'mcp_add', 'profile_intro'));--> statement-breakpoint
-- 검사 결과를 싣기 전에 올라온 채팅 파일 말풍선이 「검사 안 됨」으로 보이지 않게 채운다.
UPDATE "messages" m SET "body" = m."body" || jsonb_build_object('scan', a."scan") FROM "artifacts" a WHERE a."user_id" = m."user_id" AND a."scan" IS NOT NULL AND m."body"->>'artifactId' = a."id"::text;--> statement-breakpoint
UPDATE "messages" m SET "body" = jsonb_set(m."body", '{attachments}', (SELECT jsonb_agg(CASE WHEN a."scan" IS NULL THEN t.x ELSE t.x || jsonb_build_object('scan', a."scan") END ORDER BY t.i) FROM jsonb_array_elements(m."body"->'attachments') WITH ORDINALITY t(x, i) LEFT JOIN "artifacts" a ON a."user_id" = m."user_id" AND a."id"::text = t.x->>'artifactId')) WHERE CASE WHEN jsonb_typeof(m."body"->'attachments') = 'array' THEN jsonb_array_length(m."body"->'attachments') > 0 ELSE false END;
