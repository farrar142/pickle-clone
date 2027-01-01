CREATE TABLE "ticket_refund_notices" (
	"store_ref" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
