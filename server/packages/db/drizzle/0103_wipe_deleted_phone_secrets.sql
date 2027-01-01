-- 이미 지운 전화 기록에 남은 비밀 항목 참조를 비운다.
UPDATE "phone_calls" SET "secrets" = '[]'::jsonb WHERE "deleted_at" IS NOT NULL;
