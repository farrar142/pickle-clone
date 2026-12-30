-- 지운 문서는 내용도 비운다.
UPDATE "artifacts" SET "document" = NULL WHERE "deleted_at" IS NOT NULL AND "document" IS NOT NULL;
