CREATE TABLE "user_locations" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"device_id" uuid NOT NULL,
	"kind" text DEFAULT 'location' NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"accuracy" double precision,
	"at" timestamp with time zone NOT NULL,
	"spoken_lat" double precision,
	"spoken_lng" double precision,
	"spoken_at" timestamp with time zone,
	CONSTRAINT "user_locations_kind_check" CHECK ("user_locations"."kind" = 'location')
);
--> statement-breakpoint
ALTER TABLE "phone_data_devices" DROP CONSTRAINT "phone_data_devices_kind_check";--> statement-breakpoint
ALTER TABLE "user_locations" ADD CONSTRAINT "user_locations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_locations" ADD CONSTRAINT "user_locations_device_id_kind_phone_data_devices_device_id_kind_fk" FOREIGN KEY ("device_id","kind") REFERENCES "public"."phone_data_devices"("device_id","kind") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "phone_data_devices" ADD CONSTRAINT "phone_data_devices_kind_check" CHECK ("phone_data_devices"."kind" IN ('alarm', 'reminders', 'photos', 'music', 'steps', 'screen_time', 'location', 'location_background'));