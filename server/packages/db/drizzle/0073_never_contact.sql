ALTER TABLE "never_items" ADD COLUMN "contact_id" uuid;--> statement-breakpoint
ALTER TABLE "never_items" ADD CONSTRAINT "never_items_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- 단계가 좁아진다: 일정 내용·위치는 전부 공유, 근황은 친한 사이(명세 21 §16.15).
UPDATE "facts" SET "min_level" = 'all' WHERE "category" IN ('schedule', 'place') AND "min_level" <> 'all';--> statement-breakpoint
UPDATE "facts" SET "min_level" = 'close' WHERE "category" = 'general' AND "min_level" IN ('stranger', 'acquaintance');
