CREATE TABLE "phone_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"number_hash" text NOT NULL,
	"record" text NOT NULL,
	"code_hmac" text NOT NULL,
	"discoverable" boolean DEFAULT true NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "phonebook_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL,
	"peer_user_id" uuid NOT NULL,
	"number_hash" text NOT NULL,
	"state" text NOT NULL,
	CONSTRAINT "phonebook_links_entry_peer_key" UNIQUE("entry_id","peer_user_id"),
	CONSTRAINT "phonebook_links_state_check" CHECK ("phonebook_links"."state" IN ('linked', 'ask'))
);
--> statement-breakpoint
CREATE TABLE "phonebook_numbers" (
	"entry_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"hash" text NOT NULL,
	CONSTRAINT "phonebook_numbers_entry_id_hash_pk" PRIMARY KEY("entry_id","hash")
);
--> statement-breakpoint
CREATE TABLE "phonebook_probes" (
	"user_id" uuid NOT NULL,
	"hash" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phonebook_probes_user_id_hash_pk" PRIMARY KEY("user_id","hash")
);
--> statement-breakpoint
CREATE TABLE "phonebook_unlinked" (
	"user_id" uuid NOT NULL,
	"peer_user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phonebook_unlinked_user_id_peer_user_id_pk" PRIMARY KEY("user_id","peer_user_id")
);
--> statement-breakpoint
CREATE TABLE "sms_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"number_hash" text NOT NULL,
	"ip_hash" text NOT NULL,
	"outcome" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sms_sends_outcome_check" CHECK ("sms_sends"."outcome" IN ('sent', 'unconfirmed', 'refused', 'verified', 'reset'))
);
--> statement-breakpoint
CREATE TABLE "verified_phones" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"number_hash" text NOT NULL,
	"record" text NOT NULL,
	"discoverable" boolean DEFAULT true NOT NULL,
	"verified_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "verified_phones_number_hash_unique" UNIQUE("number_hash")
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD COLUMN "from_phonebook" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "phonebook_entries" ADD COLUMN "hashed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "phone_codes" ADD CONSTRAINT "phone_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phonebook_links" ADD CONSTRAINT "phonebook_links_entry_id_phonebook_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."phonebook_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phonebook_links" ADD CONSTRAINT "phonebook_links_peer_user_id_users_id_fk" FOREIGN KEY ("peer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phonebook_numbers" ADD CONSTRAINT "phonebook_numbers_entry_id_phonebook_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."phonebook_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phonebook_numbers" ADD CONSTRAINT "phonebook_numbers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phonebook_probes" ADD CONSTRAINT "phonebook_probes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phonebook_unlinked" ADD CONSTRAINT "phonebook_unlinked_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phonebook_unlinked" ADD CONSTRAINT "phonebook_unlinked_peer_user_id_users_id_fk" FOREIGN KEY ("peer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_sends" ADD CONSTRAINT "sms_sends_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "verified_phones" ADD CONSTRAINT "verified_phones_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "phone_codes_user_idx" ON "phone_codes" USING btree ("user_id","number_hash");--> statement-breakpoint
CREATE INDEX "phonebook_links_peer_idx" ON "phonebook_links" USING btree ("peer_user_id");--> statement-breakpoint
CREATE INDEX "phonebook_numbers_hash_idx" ON "phonebook_numbers" USING btree ("hash");--> statement-breakpoint
CREATE INDEX "phonebook_numbers_user_idx" ON "phonebook_numbers" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "phonebook_probes_at_idx" ON "phonebook_probes" USING btree ("user_id","at");--> statement-breakpoint
CREATE INDEX "sms_sends_number_idx" ON "sms_sends" USING btree ("number_hash","at");--> statement-breakpoint
CREATE INDEX "sms_sends_user_idx" ON "sms_sends" USING btree ("user_id","at");--> statement-breakpoint
CREATE INDEX "sms_sends_ip_idx" ON "sms_sends" USING btree ("ip_hash","at");--> statement-breakpoint
CREATE INDEX "sms_sends_at_idx" ON "sms_sends" USING btree ("at");