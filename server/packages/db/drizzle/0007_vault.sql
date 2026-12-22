CREATE TABLE "vault_card_sites" (
	"item_id" uuid NOT NULL,
	"chain" text[] NOT NULL,
	"bind" text NOT NULL,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vault_card_sites_item_id_chain_pk" PRIMARY KEY("item_id","chain")
);
--> statement-breakpoint
CREATE TABLE "vault_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"key_id" text NOT NULL,
	"kind" text NOT NULL,
	"site" text,
	"username" text,
	"label" text,
	"sites" jsonb,
	"allow_plain" boolean DEFAULT false NOT NULL,
	"card_last4" text,
	"card_exp" text,
	"card_holder" text,
	"record" jsonb NOT NULL,
	"totp_record" jsonb,
	"bind" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vault_items_kind_check" CHECK ("vault_items"."kind" IN ('login', 'card', 'secret'))
);
--> statement-breakpoint
CREATE TABLE "vault_keys" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"key_id" text NOT NULL,
	"sign_pk" text NOT NULL,
	"log_pk" text NOT NULL,
	"access_until" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vault_login_states" (
	"user_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"key_record" jsonb NOT NULL,
	"object_key" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vault_login_states_user_id_domain_pk" PRIMARY KEY("user_id","domain")
);
--> statement-breakpoint
CREATE TABLE "vault_one_time" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"key_id" text NOT NULL,
	"label" text NOT NULL,
	"site" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "permission_requests" DROP CONSTRAINT "permission_requests_answered_by_check";--> statement-breakpoint
ALTER TABLE "permission_requests" ADD COLUMN "kind" text DEFAULT 'permission' NOT NULL;--> statement-breakpoint
ALTER TABLE "permission_requests" ADD COLUMN "vault" jsonb;--> statement-breakpoint
ALTER TABLE "vault_card_sites" ADD CONSTRAINT "vault_card_sites_item_id_vault_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."vault_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_items" ADD CONSTRAINT "vault_items_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_keys" ADD CONSTRAINT "vault_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_login_states" ADD CONSTRAINT "vault_login_states_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_one_time" ADD CONSTRAINT "vault_one_time_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vault_one_time" ADD CONSTRAINT "vault_one_time_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "vault_items_login_key" ON "vault_items" USING btree ("user_id","site","username") WHERE "vault_items"."kind" = 'login';--> statement-breakpoint
CREATE INDEX "vault_items_user_idx" ON "vault_items" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "vault_one_time_task_idx" ON "vault_one_time" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "vault_one_time_user_idx" ON "vault_one_time" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "permission_requests" ADD CONSTRAINT "permission_requests_kind_check" CHECK ("permission_requests"."kind" IN ('permission', 'vault'));--> statement-breakpoint
ALTER TABLE "permission_requests" ADD CONSTRAINT "permission_requests_vault_pair" CHECK (("permission_requests"."kind" = 'vault') = ("permission_requests"."vault" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "permission_requests" ADD CONSTRAINT "permission_requests_answered_by_check" CHECK ("permission_requests"."answered_by" IN ('button', 'chat', 'app'));