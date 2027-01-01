CREATE TABLE "phone_data_devices" (
	"device_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phone_data_devices_device_id_kind_pk" PRIMARY KEY("device_id","kind"),
	CONSTRAINT "phone_data_devices_kind_check" CHECK ("phone_data_devices"."kind" IN ('alarm', 'reminders', 'photos', 'music', 'steps', 'screen_time'))
);
--> statement-breakpoint
CREATE TABLE "phone_shares" (
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "phone_shares_user_id_kind_pk" PRIMARY KEY("user_id","kind"),
	CONSTRAINT "phone_shares_kind_check" CHECK ("phone_shares"."kind" IN ('calendar', 'reminders', 'photos', 'music', 'steps', 'screen_time'))
);
--> statement-breakpoint
ALTER TABLE "phone_data_devices" ADD CONSTRAINT "phone_data_devices_device_id_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_data_devices" ADD CONSTRAINT "phone_data_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_shares" ADD CONSTRAINT "phone_shares_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "phone_data_devices_user_idx" ON "phone_data_devices" USING btree ("user_id","kind");