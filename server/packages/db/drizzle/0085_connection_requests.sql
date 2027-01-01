CREATE TABLE "connection_requests" (
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "connection_requests_user_id_name_pk" PRIMARY KEY("user_id","name"),
	CONSTRAINT "connection_requests_name_check" CHECK (length("connection_requests"."name") BETWEEN 1 AND 50)
);
--> statement-breakpoint
ALTER TABLE "connection_requests" ADD CONSTRAINT "connection_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;