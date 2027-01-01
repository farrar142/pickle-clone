CREATE TABLE "seen_urls" (
	"user_id" uuid NOT NULL,
	"url_hash" text NOT NULL,
	CONSTRAINT "seen_urls_user_id_url_hash_pk" PRIMARY KEY("user_id","url_hash")
);
--> statement-breakpoint
ALTER TABLE "seen_urls" ADD CONSTRAINT "seen_urls_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;