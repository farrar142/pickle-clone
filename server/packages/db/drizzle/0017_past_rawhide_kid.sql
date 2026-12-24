CREATE TABLE "pc_pairings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code_hash" text NOT NULL,
	"pc_public_key" text NOT NULL,
	"pc_mac" text NOT NULL,
	"version" text NOT NULL,
	"approval" jsonb,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pc_pairings_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
CREATE TABLE "pcs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"pc_public_key" text NOT NULL,
	"phone_public_key" text NOT NULL,
	"cap" jsonb NOT NULL,
	"version" text NOT NULL,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pcs" ADD CONSTRAINT "pcs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pcs_user_name_key" ON "pcs" USING btree ("user_id","name") WHERE revoked_at IS NULL;--> statement-breakpoint
CREATE INDEX "pcs_user_idx" ON "pcs" USING btree ("user_id");